import { createAppServer } from './server.js';

const HOST = '127.0.0.1';
const port = Number(process.env.PORT || 4173);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('PORT doit être un entier compris entre 1 et 65535.');
  process.exit(1);
}

const server = createAppServer();

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Le port ${port} est déjà utilisé. Choisissez-en un autre avec la variable PORT.`);
  } else {
    console.error(error.message);
  }
  process.exit(1);
});

server.listen(port, HOST, () => {
  console.log(`Liste de courses : http://${HOST}:${port}`);
  console.log('Ctrl+C pour arrêter.');
});
