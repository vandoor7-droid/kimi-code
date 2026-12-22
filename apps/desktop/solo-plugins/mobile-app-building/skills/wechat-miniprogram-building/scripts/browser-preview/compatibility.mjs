// Update only after the IDE DOM and input mapping have been requalified.
import {readFileSync} from 'node:fs';
const profile=JSON.parse(readFileSync(new URL('./compatibility.json',import.meta.url),'utf8'));
export const supportedIdeVersion=profile.version;
export const supportedIdeChannel=profile.channel;
