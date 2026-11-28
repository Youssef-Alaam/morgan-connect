import { createSocketProxy } from './ops/socket-proxy.js';

const socketPath = process.env['DOCKER_SOCKET'] ?? '/var/run/docker.sock';
const port = Number(process.env['PROXY_PORT'] ?? 2375);
createSocketProxy({ socketPath }).listen(port, '0.0.0.0');
