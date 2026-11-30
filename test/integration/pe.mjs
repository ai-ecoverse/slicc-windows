export const MACHINE = { i386: 0x14c, x86_64: 0x8664, arm64: 0xaa64 };

export function pe(machine, { plus = machine !== 'i386', subsystem = 3 } = {}) {
  const bytes = new Uint8Array(512);
  const view = new DataView(bytes.buffer);
  bytes.set([0x4d, 0x5a]);
  view.setUint32(0x3c, 0x40, true);
  bytes.set([0x50, 0x45, 0, 0], 0x40);
  view.setUint16(0x44, MACHINE[machine], true);
  view.setUint16(0x56, 0x0102, true);
  view.setUint16(0x58, plus ? 0x20b : 0x10b, true);
  view.setUint16(0x58 + 68, subsystem, true);
  return bytes;
}

export const MZ_ONLY = new Uint8Array([0x4d, 0x5a]);
