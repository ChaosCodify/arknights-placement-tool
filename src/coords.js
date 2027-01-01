// Grid names shared by both views.
// Columns are numbers (1, 2, 3 ...), rows are letters (A, B, C ...).
// A tile is named by row letter then column number, for example C3.
// Row A is the bottom row (letters go up) and column 1 is the left column
// (numbers go left to right). Pass the map height as rows.

export function rowLetter(r, rows) {
  let n = Math.max(0, Math.floor(Number(rows) || 0) - 1 - Math.floor(Number(r) || 0));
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

export function tileRef(r, c, rows) {
  return `${rowLetter(r, rows)}${colNumber(c)}`;
}
