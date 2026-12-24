/**
 * `bun tools/encrypted-fields.ts`
 *
 * Lists declared encrypted/secret fields from the app registry, as JSON
 * (`{"fields": ["gift-card.pin", …]}`).
 */

import { getAllResourceDefs } from '../app-registry';

const fields: string[] = [];
for (const def of getAllResourceDefs()) {
  for (const [name, field] of Object.entries(def.fields)) {
    if (field.encrypted || field.secret) {
      fields.push(`${def.singular}.${name}`);
    }
  }
}
process.stdout.write(`${JSON.stringify({ fields })}\n`);
