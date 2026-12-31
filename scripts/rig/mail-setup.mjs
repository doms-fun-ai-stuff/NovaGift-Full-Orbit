#!/usr/bin/env node
// npm run mail:setup                 asks for the Resend API key (hidden), the
//                                     inboxes allowed to get real mail, and a sender
// printf '%s' "$KEY" | npm run mail:setup -- --inbox you@example.com [--from "Name <a@b.c>"]
//                                     (sender defaults to Resend's test sender)
//                                     the same without prompts: the key comes on stdin
// npm run mail:setup -- --show       the allowlist and whether a key is stored
// npm run mail:setup -- --clear      removes the stored settings
// The key is never accepted as an argument and never printed. It lands in
// .rig/mail-relay.json (0600) and reaches only the mail sink, with --real-mail.
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { RELAY_FILE, clearRelay, readRelay, relayView, writeRelay } from './lib/mail-relay.mjs';

// Resend's test sender works without a verified domain, but Resend delivers its
// mail only to the email address of the Resend account itself.
const TEST_SENDER = 'NovaGift <onboarding@resend.dev>';
const CTRL_C = '\x03';
const BACKSPACES = ['\x7f', '\b'];

function readOptions() {
  try {
    return parseArgs({
      options: {
        show: { type: 'boolean', default: false },
        clear: { type: 'boolean', default: false },
        inbox: { type: 'string', multiple: true },
        from: { type: 'string' },
      },
    }).values;
  } catch (error) {
    console.error(`mail:setup: ${error.message}. The key is read from the hidden prompt or from stdin, never from an argument.`);
    process.exit(2);
  }
}
const values = readOptions();

function printView(view) {
  console.log(`Real-mail relay: key ${view.keyStored ? 'stored' : 'not stored'}`);
  console.log(`Approved inboxes (${view.allowlist.length}): ${view.allowlist.join(', ') || 'none'}`);
  console.log(`Sender: ${view.from ?? 'the relay default'}`);
}

/** Reads one line from a terminal without echoing it. */
function askHidden(prompt) {
  process.stdout.write(prompt);
  const stdin = process.stdin;
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.resume();
  let value = '';
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      process.stdout.write('\n');
      if (error) reject(error);
      else resolve(value.trim());
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === CTRL_C) return finish(new Error('cancelled'));
        value = BACKSPACES.includes(ch) ? value.slice(0, -1) : value + ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text.split(/\r?\n/)[0].trim();
}

async function interactive() {
  const apiKey = await askHidden('Resend API key (input hidden): ');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const inboxes = values.inbox?.join(',') || (await rl.question('Inbox address(es) allowed to receive real mail, comma-separated: '));
    console.log(`Sender: press Enter for Resend's test sender (${TEST_SENDER}); it only delivers to your Resend account's own email address.`);
    const from = values.from ?? ((await rl.question('Or give a sender on a domain you verified in Resend, for example "NovaGift <studio@your-domain>": ')).trim() || TEST_SENDER);
    return { apiKey, allowlist: inboxes.split(','), from };
  } finally {
    rl.close();
  }
}

async function fromStdin() {
  if (!values.inbox?.length) throw new Error('Without a terminal, pass --inbox (the key comes on stdin)');
  return { apiKey: await readStdin(), allowlist: values.inbox.join(',').split(','), from: values.from ?? TEST_SENDER };
}

try {
  if (values.clear) {
    clearRelay();
    console.log('Removed .rig/mail-relay.json; the rig sends no real mail.');
  } else if (values.show) {
    printView(relayView(readRelay()));
  } else {
    const settings = process.stdin.isTTY ? await interactive() : await fromStdin();
    printView(writeRelay(settings, RELAY_FILE));
    console.log('Saved .rig/mail-relay.json (mode 0600). npm run demo:real uses it; mail to any other address stays local.');
  }
} catch (error) {
  console.error(`mail:setup failed: ${error.message}`);
  process.exit(1);
}
