import fs from 'node:fs';
import {exec_command, type GetLogger} from '../exec';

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
		await exec_command('docker', [
			'compose',
			...this.env_arguments,
			'up',
			'-d',
		], get_logger(this.name), this.directory);
	}

	public async down(get_logger: GetLogger): Promise<void> {
		await exec_command('docker', [
			'compose',
			...this.env_arguments,
			'down',
		], get_logger(this.name), this.directory);
	}
}
