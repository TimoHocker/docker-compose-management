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
	 * Decrypted secrets are passed with --env-file so they can be used for
	 * interpolation without touching an existing .env file.
	 */
	public get env_arguments(): string[] {
		const secrets = `${this.directory}/secrets.env`;
		return fs.existsSync(secrets) ? ['--env-file', 'secrets.env'] : [];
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
