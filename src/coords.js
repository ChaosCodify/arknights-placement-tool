// Grid names shared by both views.
// Columns are numbers (1, 2, 3 ...), rows are letters (A, B, C ...).
// A tile is named by row letter then column number, for example C3.
// Row A is the top row and column 1 is the left column.

export function rowLetter(r) {
  let n = Math.floor(Number(r) || 0);
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

export function colNumber(c) {
  return Math.floor(Number(c) || 0) + 1;
}

export function tileRef(r, c) {
  return `${rowLetter(r)}${colNumber(c)}`;
}
