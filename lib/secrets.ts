import fs from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {dirname, join} from 'node:path';
import {debug} from 'debug';

const log = debug('sapphirecode:dcm:secrets');

const CONFIG_FILE = './secrets.json';
const DEFAULT_TARGET_FILE = 'secrets.env';

const ENV_FILE_LINE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;

interface Secrets_config {
	enabled?: boolean;
	sops_binary?: string;
	age_key_file?: string;
	source_directory?: string;
	target_directory?: string;
	target_file_name?: string;
	input_type?: string;
	output_type?: string;
	files?: Secrets_file[];
}

interface Secrets_file {
	/** sops encrypted file to decrypt. */
	source: string;
	/** Path the decrypted content is written to. */
	target: string;
	/** Read this key from the decrypted file instead of writing it as a whole. */
	key?: string;
	input_type?: string;
	output_type?: string;
	/** Octal permissions for the written file, defaults to 0600. */
	mode?: string;
}

async function read_config(): Promise<Secrets_config | null> {
	try {
		const file = await fs.readFile(CONFIG_FILE, 'utf8');
		return JSON.parse(file) as Secrets_config;
	} catch {
		return null;
	}
}

function run_command_raw(
	command: string,
	args: string[],
	env: Record<string, string>,
): Promise<Buffer> {
	log('run:', command, args.join(' '));
	return new Promise<Buffer>((resolve, reject) => {
		const proc = spawn(command, args, {
			stdio: ['ignore', 'pipe', 'pipe'],
			env: {...process.env, ...env},
		});

		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		proc.stdout.on('data', (chunk: Buffer) => {
			stdout.push(chunk);
		});
		proc.stderr.on('data', (chunk: Buffer) => {
			stderr.push(chunk);
		});
		proc.on('error', reject);
		proc.on('close', code => {
			if (code !== 0) {
				const message = Buffer.concat(stderr).toString().trim();
				reject(new Error(`${command} exited with code ${code}: ${message}`));
				return;
			}

			resolve(Buffer.concat(stdout));
		});
	});
}

async function run_command(
	command: string,
	args: string[],
	env: Record<string, string>,
): Promise<string> {
	const output = await run_command_raw(command, args, env);
	return output.toString();
}

/**
 * Encode one secret value so that a dotenv parser reads it back unchanged.
 *
 * Compose parses env files as dotenv: unquoted values expand `$VAR` / `${VAR}`
 * and are cut at ` #`, so a password like `p@ss$word` silently loses everything
 * from the `$` on, and a `#` after a space starts a comment. Only double quotes
 * support escapes (`\n`, `\t`, `\\`, `\"`, `\$`), so every value is written
 * double-quoted with the characters special in that form escaped. `sops -d`
 * emits raw values, which is why the quoting has to happen here and not in the
 * compose files.
 */
function quote_value(value: string): string {
	const escaped = value
		.replaceAll('\\', '\\\\')
		.replaceAll('"', '\\"')
		.replaceAll('$', '\\$')
		.replaceAll('\n', '\\n');
	return `"${escaped}"`;
}

/**
 * Rewrite a decrypted dotenv file so compose reads every value byte for byte.
 *
 * Only `KEY=value` lines are touched; comments, blank lines and anything that
 * does not look like a dotenv assignment are kept as they are.
 */
export function encode_env_file(plain: string): string {
	return plain
		.split('\n')
		.map(line => {
			const match = ENV_FILE_LINE.exec(line);
			return match ? `${match[1]}=${quote_value(match[2])}` : line;
		})
		.join('\n');
}

/**
 * Optional sops integration.
 *
 * When ./secrets.json exists and is enabled, every encrypted env file in the
 * source directory is decrypted into <target>/<service>/<target_file_name>
 * before the compose files are used. The decrypted file is passed to docker
 * compose with --env-file (see Service.env_arguments), so existing .env files
 * keep working and are not overwritten.
 *
 * The optional `files` list writes decrypted secrets to arbitrary paths. That is
 * for consumers which need a real file instead of an environment variable
 * (OpenDKIM keys, certificates, ...), so no init script has to materialise them
 * at container start.
 *
 * Runs on every dcm invocation, so both a manual `dcm up` and the boot starter
 * pick up changed or newly added secrets.
 */
export async function decrypt_secrets(): Promise<void> {
	const config = await read_config();
	if (config === null) {
		log('no secrets.json, skipping');
		return;
	}

	if (config.enabled === false) {
		log('secrets disabled, skipping');
		return;
	}

	const key_file = config.age_key_file;
	if (!key_file) {
		throw new Error('secrets.json: age_key_file is required');
	}

	const sops = config.sops_binary ?? 'sops';
	const source = config.source_directory ?? './secrets';
	const target = config.target_directory ?? './services';
	const target_file = config.target_file_name ?? DEFAULT_TARGET_FILE;
	const input_type = config.input_type ?? 'dotenv';
	const output_type = config.output_type ?? 'dotenv';

	let entries: string[];
	try {
		entries = await fs.readdir(source);
	} catch {
		log('no secrets directory, skipping');
		return;
	}

	const env_files = entries.filter(file => file.endsWith('.env')).sort();

	if (env_files.length > 0) {
		log('decrypting', env_files.length, 'secret file(s) with key', key_file);
	}

	await decrypt_env_files(env_files, {source, target, target_file, input_type, output_type}, sops, key_file);
	await decrypt_literal_files(config.files ?? [], sops, key_file);
}

interface Env_file_options {
	source: string;
	target: string;
	target_file: string;
	input_type: string;
	output_type: string;
}

async function decrypt_env_files(
	env_files: string[],
	options: Env_file_options,
	sops: string,
	key_file: string,
): Promise<void> {
	const {source, target, target_file, input_type, output_type} = options;

	for (const file of env_files) {
		const service = file.slice(0, -'.env'.length);
		const source_file = join(source, file);
		const target_dir = join(target, service);
		const output_file = join(target_dir, target_file);

		const plain = await run_command(sops, [
			'-d',
			'--input-type', input_type,
			'--output-type', output_type,
			source_file,
		], {SOPS_AGE_KEY_FILE: key_file});

		// sops writes raw values; compose would interpolate them on read.
		const contents = output_type === 'dotenv' ? encode_env_file(plain) : plain;

		await fs.mkdir(target_dir, {recursive: true});
		await fs.writeFile(output_file, contents, {mode: 0o600});
		await fs.chmod(output_file, 0o600);
		console.log(`decrypted ${source_file} -> ${output_file}`);
	}
}

function parse_mode(mode: string | undefined): number {
	if (!mode) {
		return 0o600;
	}

	const parsed = Number.parseInt(mode, 8);
	if (Number.isNaN(parsed) || parsed < 0 || parsed > 0o777) {
		throw new Error(`secrets.json: invalid file mode ${mode}`);
	}

	return parsed;
}

/**
 * Decrypt the `files` entries of secrets.json.
 *
 * An entry with `key` reads that key from a dotenv (or other structured) file,
 * an entry without it decrypts the source as a whole (binary input/output by
 * default). Either way the result is written to `target` and replaces what was
 * there before, so a rotated secret lands on the next dcm run.
 */
async function decrypt_literal_files(
	files: Secrets_file[],
	sops: string,
	key_file: string,
): Promise<void> {
	for (const entry of files) {
		if (!entry.source || !entry.target) {
			throw new Error('secrets.json: files entries need source and target');
		}

		const mode = parse_mode(entry.mode);
		let content: Buffer | string;

		if (entry.key) {
			const json = await run_command(sops, [
				'-d',
				'--input-type', entry.input_type ?? 'dotenv',
				'--output-type', 'json',
				entry.source,
			], {SOPS_AGE_KEY_FILE: key_file});

			let values: Record<string, unknown>;
			try {
				values = JSON.parse(json) as Record<string, unknown>;
			} catch {
				throw new Error(`secrets.json: ${entry.source} is not a valid sops file`);
			}

			const value = values[entry.key];
			if (typeof value !== 'string') {
				throw new Error(`secrets.json: ${entry.source} has no key ${entry.key}`);
			}

			content = value.endsWith('\n') ? value : value + '\n';
		} else {
			content = await run_command_raw(sops, [
				'-d',
				'--input-type', entry.input_type ?? 'binary',
				'--output-type', entry.output_type ?? 'binary',
				entry.source,
			], {SOPS_AGE_KEY_FILE: key_file});
		}

		await fs.mkdir(dirname(entry.target), {recursive: true});
		await fs.writeFile(entry.target, content, {mode});
		await fs.chmod(entry.target, mode);
		const label = entry.key ? `${entry.source}:${entry.key}` : entry.source;
		console.log(`decrypted ${label} -> ${entry.target}`);
	}
}
