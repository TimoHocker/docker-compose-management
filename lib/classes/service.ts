import fs from 'node:fs';
import {exec_command, type GetLogger} from '../exec';

/**
 * Prefix an error with the service it came from, so a failure while running many
 * services in parallel says which one broke instead of only printing a stack trace.
 */
export function with_service_context(
	action: 'starting' | 'stopping' | 'building' | 'pulling',
	service: string,
	error: unknown,
): Error {
	const message = error instanceof Error ? error.message : String(error);
	const headline = `Error while ${action} ${service}`;
	const wrapped = new Error(`${headline}: ${message}`, {cause: error});
	// The headline has to be part of the stack: node prints the stack, not the
	// message, for an uncaught error, and overwriting it with the original one
	// would hide the service name again.
	wrapped.stack = `${headline}\n${error instanceof Error ? error.stack ?? message : message}`;

	return wrapped;
}

export class Service {
	public name: string;
	public dependsOn: string[] = [];
	public isPassive: boolean;
	public buildable = false;
	public images: string[] = [];

	public constructor(name: string, isPassive: boolean) {
		this.name = name;
		this.isPassive = isPassive;
	}

	public get directory(): string {
		return `services/${this.name}`;
	}

	public get compose_file(): string {
		return `${this.directory}/docker-compose.yml`;
	}

	/**
	 * Extra docker compose arguments for this service.
	 *
	 * Compose stops auto-loading the service `.env` as soon as any --env-file is
	 * given, so the `.env` is passed explicitly first and the decrypted secrets
	 * second: interpolation sees both, with secrets taking precedence. Without
	 * that, a `$VAR` taken from `.env` would silently resolve to an empty string.
	 */
	public get env_arguments(): string[] {
		const secrets = `${this.directory}/secrets.env`;
		if (!fs.existsSync(secrets)) {
			return [];
		}

		const args: string[] = [];
		if (fs.existsSync(`${this.directory}/.env`)) {
			args.push('--env-file', '.env');
		}

		args.push('--env-file', 'secrets.env');
		return args;
	}

	public async up(get_logger: GetLogger): Promise<void> {
		try {
			await exec_command('docker', [
				'compose',
				...this.env_arguments,
				'up',
				'-d',
			], get_logger(this.name), this.directory);
		} catch (error) {
			throw with_service_context('starting', this.name, error);
		}
	}

	public async down(get_logger: GetLogger): Promise<void> {
		try {
			await exec_command('docker', [
				'compose',
				...this.env_arguments,
				'down',
			], get_logger(this.name), this.directory);
		} catch (error) {
			throw with_service_context('stopping', this.name, error);
		}
	}
}
