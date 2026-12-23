// The relay's filter for 3.3-alpha servers (zandronum-proto.mjs clientCommand): Zstandard frames are
// opened with the 3.3 dictionary and filtered like Huffman ones; CLC_ACSUSERINFO (51) passes to 3.3
// servers only; nothing Zstandard goes to a 3.2.1 server.   node relay/test/proto33-test.mjs
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { clientCommand } from '../zandronum-proto.mjs';

const dict = fs.readFileSync(fileURLToPath(new URL('../zstddict-3.3.bin', import.meta.url)));
const V33 = '3.3-alpha-r260925-2352', V321 = '3.2.1-r250804-2140';
const packet = (cmd, n = 150) => { const b = Buffer.alloc(n, 0); b[0] = cmd; return b; };
const zstd = (raw) => zlib.zstdCompressSync(raw, { dictionary: dict });
const huff = (raw) => Buffer.concat([Buffer.from([0xff]), raw]);

let failed = 0;
const check = (what, got, want) => {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${what}  (${got})`);
};
check('Zstandard CLC_USERINFO to a 3.3 server', clientCommand(zstd(packet(3)), V33), 3);
check('Zstandard CLC_ACSUSERINFO to a 3.3 server', clientCommand(zstd(packet(51)), V33), 51);
check('Zstandard to a server not polled yet', clientCommand(zstd(packet(3)), null), 3);
check('Zstandard to a 3.2.1 server: refused', clientCommand(zstd(packet(3)), V321), -1);
check('Huffman 51 to a 3.3 server', clientCommand(huff(packet(51)), V33), 51);
check('Huffman 51 to a 3.2.1 server (SRP): refused', clientCommand(huff(packet(51)), V321), -1);
check('Zstandard SRP/RCON (52): refused', clientCommand(zstd(packet(52)), V33), -1);
check('a broken Zstandard frame: refused', clientCommand(Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 1, 2, 3]), V33), -1);
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
