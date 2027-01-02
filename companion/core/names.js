'use strict';
// Slot's own rules for names and order, from library.rs and index.rs, so that
// what is shown here is what the handheld will show.

const SINGLES = 'singles';
const MANY = ['various artists', 'various', 'va', 'v.a.'];

function natural(a, b) {
  const split = (s) => s.toLowerCase().match(/\d+|\D/gu) || [];
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const [p, q] = [x[i], y[i]];
    if (/^\d/.test(p) && /^\d/.test(q)) {
      const [m, n] = [p.replace(/^0+/, ''), q.replace(/^0+/, '')];
      if (m.length !== n.length) return m.length - n.length;
      if (m !== n) return m < n ? -1 : 1;
    } else if (p !== q) {
      return p < q ? -1 : 1;
    }
  }
  return x.length - y.length;
}

const ext = (name) => {
  const at = name.lastIndexOf('.');
  return at > 0 ? name.slice(at + 1).toLowerCase() : '';
};
const stem = (name) => {
  const at = name.lastIndexOf('.');
  return at > 0 ? name.slice(0, at) : name;
};

function titleFrom(name) {
  const whole = stem(name);
  let rest = whole.replace(/^\d+/, '');
  const second = rest.length < whole.length && rest.match(/^[.-]\d\d(?!\d)/);
  if (second) rest = rest.slice(second[0].length);
  const bare = rest.replace(/^[ \-._]+/, '');
  return rest.length < whole.length && bare.length < rest.length && bare ? bare : whole;
}

function filedUnder(tags) {
  const many = tags.albumArtist && MANY.includes(tags.albumArtist.toLowerCase());
  const by = (!many && tags.albumArtist) || tags.artist || '';
  const ends = [' feat.', ' ft.', ' featuring ', ' (feat', ' (ft']
    .map((g) => by.toLowerCase().indexOf(g))
    .filter((i) => i >= 0);
  return by.slice(0, ends.length ? Math.min(...ends) : by.length).trim();
}

/// Whether the tags' numbers give an order, or the file names should.
function trusted(tags) {
  const seen = new Set();
  return tags.every((t) => {
    const key = `${t.disc || 1}/${t.number}`;
    if (t.number == null || seen.has(key)) return false;
    return seen.add(key);
  });
}

const PARTS = ['part', 'disc', 'disk', 'cd'];

/// A name without its part, or null for one with no part in it.
function withoutPart(name) {
  const words = name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const number = (w) => /^\d+$/.test(w || '');
  const rest = [];
  let had = false;
  for (let i = 0; i < words.length; i++) {
    const p = PARTS.find((q) => words[i].startsWith(q));
    const after = p ? words[i].slice(p.length) : null;
    if (after === '' && number(words[i + 1])) {
      had = true;
      i++;
    } else if (after && number(after)) {
      had = true;
    } else {
      rest.push(words[i]);
    }
  }
  return had ? rest.join(' ') : null;
}

/// A name the card's file system will take. Windows would quietly drop a dot or
/// a space from the end, and the file would then not be where it was put.
function safe(name) {
  const clean = name
    .normalize('NFC')
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 180)
    .trim();
  if (!clean) return '_';
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean) ? `_${clean}` : clean;
}

module.exports = {
  SINGLES, natural, ext, stem, titleFrom, filedUnder, trusted, withoutPart, safe,
};
