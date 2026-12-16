// High byte matches Rust OrderKind. Low byte carries current activity flags.
export function unitStatus(flags) {
  const order = flags >>> 8;
  if (flags & 64) return 'Garrison';
  if (order === 9) return 'Follow';
  if (order === 8) return 'Escape';
  if (order === 4) return 'Board';
  if (order === 5) return 'Pickup';
  if (order === 6) return 'Unload';
  if (order === 7 && !(flags & 6)) return 'Escape';
  if (flags & 128 || order === 2 || order === 3) return 'Assault';
  if (flags & 2) return 'Repair';
  if (flags & 4 || order === 7) return 'Resupply';
  return order === 1 ? 'Move' : 'Hold';
}
