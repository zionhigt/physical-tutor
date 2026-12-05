// Agent factice : imite `claude -p --input-format stream-json --output-format stream-json`
// et appelle les vrais outils MCP du serveur. Sert aux tests, sans consommer de quota.
//
// Comportements déclenchés par des marqueurs dans le message :
//   #think    produit un bloc de réflexion
//   #hint     publie un indice avec post_message
//   #profile  met à jour le journal du profil
//   #end      clôt la session
//   #forward  clôt la session en transmettant le message (seulement dans une session reprise)
//   #create:<nom>    crée un thème et y transmet le message (dans une session reprise),
//                    en citant le message comme approbation
//   #switch:<thème>  passe dans un thème existant, même chose
//   #noapproval:<nom> tente de créer un thème sans citer l'apprenant
//   #crash    s'arrête sans répondre
//   #slow     ne répond pas avant 10 s
// Sinon, répond « Écho : <message> ».
import fs from 'node:fs';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const resume = option('--resume');
const sessionId = resume ?? randomUUID();
const mcpUrl = Object.values(JSON.parse(option('--mcp-config')).mcpServers)[0].url;

if (process.env.FAKE_CLAUDE_LOG) {
  fs.appendFileSync(
    process.env.FAKE_CLAUDE_LOG,
    JSON.stringify({ args, cwd: process.cwd(), claudecode: process.env.CLAUDECODE ?? null, sessionId }) + '\n',
  );
}

const out = (msg) => process.stdout.write(JSON.stringify({ ...msg, session_id: sessionId }) + '\n');

let client;
async function callTool(name, toolArgs) {
  if (!client) {
    client = new Client({ name: 'fake-claude', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl)));
  }
  return client.callTool({ name, arguments: toolArgs });
}

let initSent = false;
for await (const line of readline.createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const text = JSON.parse(line).message.content.map((b) => b.text).join('');
  if (!initSent) {
    out({ type: 'system', subtype: 'init', tools: ['mcp__pedagogue__read_history'], mcp_servers: [{ name: 'pedagogue', status: 'connected' }] });
    initSent = true;
  }
  if (text.includes('#crash')) {
    process.stderr.write('boom');
    process.exit(3);
  }
  if (text.includes('#slow')) await new Promise((r) => setTimeout(r, 10_000));

  const content = [];
  if (text.includes('#think')) content.push({ type: 'thinking', thinking: 'Je réfléchis.' });
  if (text.includes('#hint')) {
    await callTool('post_message', { type: 'hint', text: 'Que vaut $E(0)$ ?' });
    content.push({ type: 'tool_use', id: 'tool_1', name: 'mcp__pedagogue__post_message', input: {} });
  }
  if (text.includes('#profile')) {
    await callTool('update_profile', { section: 'Journal de progression', content: '- 2026-12-05 · test' });
  }

  const themeChange = resume && text.match(/#(create|switch|noapproval):([\w-]+)/);
  if (themeChange) {
    const [, kind, name] = themeChange;
    const learnerWords = kind === 'noapproval' ? 'une phrase que personne n\'a écrite' : text.split('\n').at(-1);
    const result = await callTool(kind === 'switch' ? 'switch_theme' : 'create_theme', {
      ...(kind === 'switch' ? { theme: name } : { name }),
      learner_words: learnerWords,
      forward_message: kind !== 'noapproval',
    });
    content.push({ type: 'text', text: `${result.isError ? 'Refusé' : 'Changement'} : ${result.content.map((b) => b.text).join('')}` });
    out({ type: 'assistant', message: { role: 'assistant', content } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
    continue;
  }

  const forwarding = text.includes('#forward') && resume;
  if (forwarding) await callTool('end_session', { forward_message: true });
  else if (text.includes('#end')) await callTool('end_session', {});

  if (!forwarding) content.push({ type: 'text', text: `Écho : ${text}` });
  out({ type: 'assistant', message: { role: 'assistant', content } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
}
await client?.close();
