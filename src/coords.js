// Grid names shared by both views.
// Columns are letters (A, B, C ...), rows are numbers (1, 2, 3 ...).
// A tile is named by column then row, for example C3.

export function colLetter(c) {
  let n = Math.floor(Number(c) || 0);
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

export function rowNumber(r) {
  return Math.floor(Number(r) || 0) + 1;
}

export function tileRef(r, c) {
  return `${colLetter(c)}${rowNumber(r)}`;
}
