import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const inbox = join(tmpdir(), 'cindy-aibert-platform-dev', 'email-capture');
const fixtureAddress = /^RCPT TO:<([a-z0-9][a-z0-9_.+-]{0,63}@cindy-aibert\.test)>$/i;
mkdirSync(inbox, { recursive: true, mode: 0o700 });

createServer((socket) => {
  socket.setTimeout(15_000, () => socket.destroy());
  socket.on('error', () => socket.destroy());
  let recipient;
  let message;
  let messageLength = 0;
  const send = (line) => socket.write(line + '\r\n');
  send('220 Albert local fixture SMTP');
  const lines = createInterface({ input: socket, crlfDelay: Infinity });
  lines.on('line', (line) => {
    if (message !== undefined) {
      if (line !== '.') {
        messageLength += line.length + 1;
        if (messageLength > 16_384) {
          socket.end('552 Fixture message too large\r\n');
          lines.close();
        } else {
          message.push(line);
        }
        return;
      }
      const body = Buffer.from(message.slice(message.indexOf('') + 1).join(''), 'base64').toString();
      const code = /验证码为：([0-9]{6})(?![0-9])/.exec(body)?.[1];
      try {
        if (code) writeFileSync(join(inbox, recipient), code + '\n', { mode: 0o600 });
        send('250 Received');
      } catch {
        send('451 Could not save fixture mail');
      }
      message = recipient = undefined;
      return;
    }
    if (/^(?:EHLO|HELO) /i.test(line)) {
      send('250 localhost');
    } else if (/^MAIL FROM:/i.test(line)) {
      recipient = undefined;
      send('250 OK');
    } else if (/^RCPT TO:/i.test(line)) {
      recipient = fixtureAddress.exec(line)?.[1].toLowerCase();
      send(recipient ? '250 OK' : '550 Fixture accepts @cindy-aibert.test only');
    } else if (line === 'DATA' && recipient) {
      message = [];
      messageLength = 0;
      send('354 Send message');
    } else if (line === 'QUIT') {
      socket.end('221 Bye\r\n');
    } else {
      send('503 Unsupported fixture command or sequence');
    }
  });
}).listen(19284, '127.0.0.1', () => console.log('Albert SMTP capture ready on 127.0.0.1:19284'));
