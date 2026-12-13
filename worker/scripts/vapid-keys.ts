// Prints a new VAPID key pair for closed-app notifications. Run once, then
// store the values as Worker secrets (see docs/SETUP.md). Nothing is written
// to disk. Generating new keys signs out every subscribed device.
import { generateVapidKeys } from '../src/push/webpush';

const { publicKey, privateKey } = await generateVapidKeys();
console.log(`VAPID_PUBLIC_KEY  ${publicKey}`);
console.log(`VAPID_PRIVATE_KEY ${privateKey}`);
console.log('\nStore each with: pnpm --filter worker exec wrangler secret put <NAME>');
console.log('Also set VAPID_SUBJECT to a contact such as mailto:you@example.com.');
