// Runs the mock OMS and the landing system side by side for local use.
import { spawn } from 'node:child_process';

const procs = ['src/mock-oms/server.ts', 'src/server/index.ts'].map((f) => spawn(process.execPath, ['--disable-warning=ExperimentalWarning', f], { stdio: 'inherit' }));
const stop = () => procs.forEach((p) => p.kill());
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
procs.forEach((p) => p.on('exit', stop));
