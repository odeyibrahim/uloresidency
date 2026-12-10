// Writes whatsapp-templates.md from functions/lib/templates.js, so the text you submit to Meta is the text the code sends.
import fs from 'node:fs';
import { TEMPLATES, varCount } from '../functions/lib/templates.js';

const who = { desk: 'front desk', owner: 'owner', guest: 'guest', 'owner+desk': 'owner and front desk' };
let out = `# WhatsApp templates to submit to Meta (only needed if you use the WhatsApp Cloud API)

The same texts are what Telegram, CallMeBot and SMS send as plain messages, so nothing has to be approved for those.

Generated from \`functions/lib/templates.js\` (run \`npm run templates\` after changing it). Submit each one in
**WhatsApp Manager > Message templates**. Category **Utility**, language **English** (code \`en\`), exact names as below.
Fill the sample values when Meta asks for examples. Approval takes minutes to a day. Until a template is approved, sends for it fail
and are retried for 24 hours (see the notification_log table).

Meta's rules, already followed by every text here: no variable at the very start or end, no two variables side by side,
no line breaks inside a value.

Who gets each message: set WA_OWNER and WA_DESK (digits with country code, comma-separated for several people). Guest messages go to the number the guest typed.

`;
for (const [name, t] of Object.entries(TEMPLATES)) {
  out += `## ${name}  (${varCount(t.body)} variables, to ${who[t.to] || t.to})\n\`\`\`\n${t.body}\n\`\`\`\nSamples: ${t.example.join(' / ')}\n\n`;
}
fs.writeFileSync(new URL('../whatsapp-templates.md', import.meta.url), out);
console.log('wrote whatsapp-templates.md');
