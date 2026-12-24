/** Builds a small 64-bit ELF file: a header, one section's bytes, and the section table after them. */
export interface ElfShape {
  /** Where the section's bytes end, which must be past the header. */
  sectionEnd: number
  /** Where the section table starts. The default is right after the section. */
  tableStart?: number
}

const HEADER = 64
const ENTRY = 64
const PROGBITS = 1
const NOBITS = 8

export function elf ({ sectionEnd, tableStart = sectionEnd }: ElfShape): Buffer {
  const count = 3
  const bytes = Buffer.alloc(Math.max(sectionEnd, tableStart + count * ENTRY), '#')
  bytes.fill(0, 0, HEADER)
  bytes.write('\x7fELF', 0, 'latin1')
  bytes.set([2, 1, 1], 4) // 64-bit, little-endian, version 1
  bytes.writeBigUInt64LE(BigInt(tableStart), 0x28)
  bytes.writeUInt16LE(HEADER, 0x34)
  bytes.writeUInt16LE(ENTRY, 0x3a)
  bytes.writeUInt16LE(count, 0x3c)
  bytes.fill(0, tableStart, tableStart + count * ENTRY)
  const section = (index: number, type: number, offset: number, size: number): void => {
    const at = tableStart + index * ENTRY
    bytes.writeUInt32LE(type, at + 4)
    bytes.writeBigUInt64LE(BigInt(offset), at + 0x18)
    bytes.writeBigUInt64LE(BigInt(size), at + 0x20)
  }
  // Entry 0 is always empty. A NOBITS section takes no room in the file, whatever size it names.
  section(1, PROGBITS, HEADER, sectionEnd - HEADER)
  section(2, NOBITS, HEADER, 1_000_000)
  return bytes
}
