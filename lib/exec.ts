import {spawn} from 'node:child_process';
import chalk from 'chalk';
import {debug} from 'debug';

const log = debug('sapphirecode:dcm:exec');

type Logger = (message: string) => void;
type GetLogger = (label: string) => Logger;

type CommandError = Error & {
	code: number | null;
	stdout: string;
	stderr: string;
};

const error_output_limit = 4000;

function tail(text: string): string {
	const trimmed = text.trim();
	if (trimmed.length <= error_output_limit) {
		return trimmed;
	}

	return `…${trimmed.slice(-error_output_limit)}`;
}

function command_error(
	command: string,
	code: number | null,
	stdout: string,
	stderr: string,
): CommandError {
	const details = [`${command} exited with code ${code}`];
	const standard_error = tail(stderr);
	const standard_output = tail(stdout);
	if (standard_error) {
		details.push(`stderr:\n${standard_error}`);
	}

	if (standard_output) {
		details.push(`stdout:\n${standard_output}`);
	}

	return Object.assign(new Error(details.join('\n\n')), {
		code,
		stdout,
		stderr,
	});
}

async function spawn_command(
	command: string,
	args: string[],
	cwd: string,
	logger?: Logger | null,
): Promise<string> {
	const printable = `${command} ${args.join(' ')}`;
	log(`spawn_command: ${printable}`);
	log(`cwd: ${cwd}`);
	return new Promise<string>((resolve, reject) => {
		const proc = spawn(command, args, {cwd, stdio: 'pipe'});
		let data = '';
		let error_data = '';
		let stdout_line = '';
		let stderr_line = '';

		const flush = () => {
			if (!logger) {
				return;
			}

			if (stdout_line) {
				logger(stdout_line);
				stdout_line = '';
			}

			if (stderr_line) {
				logger(chalk.red(stderr_line));
				stderr_line = '';
			}
		};

		proc.on('close', code => {
			flush();
			log(`${printable} exited with code ${code}`);
			if (code !== 0) {
				reject(command_error(printable, code, data, error_data));
				return;
			}

			resolve(data);
		});
		proc.on('error', error => {
			reject(error);
		});
		proc.stdout.on('data', chunk => {
			data += chunk;
			if (!logger) {
				return;
			}

			stdout_line += chunk;
			if (stdout_line.includes('\n')) {
				const lines = stdout_line.split('\n');
				stdout_line = lines.pop() || '';
				logger(lines.join('\n'));
			}
		});
		proc.stderr.on('data', chunk => {
			error_data += chunk;
			if (!logger) {
				return;
			}

			stderr_line += chunk;
			if (stderr_line.includes('\n')) {
				const lines = stderr_line.split('\n');
				stderr_line = lines.pop() || '';
				logger(chalk.red(lines.join('\n')));
			}
		});
	});
}

async function exec_command(
	command: string,
	args: string[],
	logger: Logger,
	cwd = '.',
): Promise<void> {
	log(`exec_command: ${command} ${args.join(' ')}`);
	await spawn_command(command, args, cwd, logger);
}

async function run_command(
	command: string,
	args: string[],
	cwd = '.',
): Promise<string> {
	log(`run_command: ${command} ${args.join(' ')}`);
	return spawn_command(command, args, cwd);
}

export {
	exec_command, run_command, type Logger, type GetLogger,
};
