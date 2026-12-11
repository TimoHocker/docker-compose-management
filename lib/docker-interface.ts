import {type Stream} from 'node:stream';
import {Task, type TaskListHorizontal} from '@sapphirecode/tasks';
import chalk from 'chalk';
import Docker from 'dockerode';

const docker = new Docker();

function get_task(
	list: Record<string, Task>,
	task_list: TaskListHorizontal,
	id: string,
) {
	if (!list[id]) {
		list[id] = new Task();
		task_list.tasks.push(list[id]);
	}

	return list[id];
}

export async function pull_image(
	image: string,
	task_list: TaskListHorizontal,
	log_error: (error: string) => void,
): Promise<void> {
	task_list.label.value = `Pulling ${image}`;
	const tasks: Record<string, Task> = {};

	return new Promise<void>(resolve => {
		let isFailed = false;
		docker.pull(image, (error: string, stream: Stream) => {
			if (error) {
				for (const existing of task_list.tasks) {
					existing.completed = true;
					existing.progress = 1;
					existing.state = 'skipped';
				}

				const task = new Task();
				task_list.tasks.push(task);
				task.completed = true;
				task.progress = 1;
				task.state = 'failed';
				log_error(error);
				isFailed = true;
				resolve();
				return;
			}

			stream.on('end', () => {
				if (isFailed) {
					return;
				}

				if (task_list.tasks.length === 0) {
					const task = new Task();
					task_list.tasks.push(task);
					task.completed = true;
					task.state = 'successful';
					task.progress = 1;
				}

				resolve();
			});
			// The pull progress stream is newline-delimited JSON and a chunk can hold
			// several objects (or a partial one), so parse line by line instead of
			// JSON.parse()-ing the raw chunk.
			let buffer = '';
			const handle_line = (line: string) => {
				const trimmed = line.trim();
				if (!trimmed) {
					return;
				}

				let content: {
					status?: string;
					id?: string;
					progressDetail?: {current: number; total: number};
					error?: string;
				};
				try {
					content = JSON.parse(trimmed) as typeof content;
				} catch {
					// Not a JSON line (docker also emits plain status lines).
					return;
				}

				if (content.error) {
					log_error(`${image}: ${content.error}`);
					// The daemon reports a rejected pull inside the stream, not as
					// a stream error; fail the tasks here instead of letting 'end'
					// mark the image as pulled.
					isFailed = true;
					for (const existing of task_list.tasks) {
						existing.completed = true;
						existing.progress = 1;
						existing.state = 'failed';
					}

					resolve();
					return;
				}

				if (!content.status) {
					return;
				}

				if (![
					'Already exists',
					'Pull complete',
					'Waiting',
					'Pulling fs layer',
					'Extracting',
					'Downloading',
					'Download complete',
					'Verifying Checksum',
				].includes(content.status)) {
					return;
				}

				const task = get_task(tasks, task_list, content.id ?? '');
				switch (content.status) {
					case 'Already exists':
					case 'Pull complete': {
						task.color = chalk.green;
						task.progress = 1;
						task.completed = true;
						task.state = 'successful';
						break;
					}

					case 'Waiting': {
						task.progress = 0.25;
						task.state = 'paused';
						break;
					}

					case 'Pulling fs layer': {
						task.progress = 0;
						task.state = 'running';
						task.color = chalk.white;
						break;
					}

					case 'Extracting': {
						if (!content.progressDetail) {
							break;
						}

						task.progress = 0.5 + (0.5 * content.progressDetail.current
							/ content.progressDetail.total);
						task.color = chalk.cyan;
						task.state = 'running';
						break;
					}

					case 'Downloading': {
						if (!content.progressDetail) {
							break;
						}

						task.progress = (0.5 * content.progressDetail.current
							/ content.progressDetail.total);
						task.color = chalk.white;
						task.state = 'running';
						break;
					}

					case 'Download complete': {
						task.progress = 0.5;
						task.color = chalk.gray;
						task.state = 'running';
						break;
					}

					case 'Verifying Checksum': {
						task.progress = 0.5;
						task.color = chalk.yellow;
						task.state = 'running';
						break;
					}

					default: {
						break;
					}
				}
			};

			stream.on('data', (data: Buffer | string) => {
				if (isFailed) {
					return;
				}

				buffer += data.toString();
				const lines = buffer.split('\n');
				buffer = lines.pop() ?? '';
				for (const line of lines) {
					handle_line(line);
				}
			});
			stream.on('end', () => {
				if (isFailed) {
					return;
				}

				if (buffer) {
					handle_line(buffer);
					buffer = '';
				}
			});
		});
	});
}
