import fs from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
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
}

async function read_config(): Promise<Secrets_config | null> {
	try {
		const file = await fs.readFile(CONFIG_FILE, 'utf8');
		return JSON.parse(file) as Secrets_config;
	} catch {
		return null;
	}
}

function run_command(
	command: string,
	args: string[],
	env: Record<string, string>,
): Promise<string> {
	log('run:', command, args.join(' '));
	return new Promise<string>((resolve, reject) => {
		const proc = spawn(command, args, {
			stdio: ['ignore', 'pipe', 'pipe'],
			env: {...process.env, ...env},
		});

		let stdout = '';
		let stderr = '';
		proc.stdout.on('data', chunk => {
			stdout += chunk;
		});
		proc.stderr.on('data', chunk => {
			stderr += chunk;
		});
		proc.on('error', reject);
		proc.on('close', code => {
			if (code !== 0) {
				reject(new Error(`${command} exited with code ${code}: ${stderr.trim()}`));
				return;
			}

			resolve(stdout);
		});
	});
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
	if (env_files.length === 0) {
		log('no secret files found');
		return;
	}

	log('decrypting', env_files.length, 'secret file(s) with key', key_file);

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
