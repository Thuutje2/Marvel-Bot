// utils/cardImage.js  -  draws the comic-book style card
// Needs: npm install @napi-rs/canvas @fontsource/bangers @fontsource/comic-neue
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');

const font = (file) => GlobalFonts.registerFromPath(require.resolve(file));
font('@fontsource/bangers/files/bangers-latin-400-normal.woff2');
font('@fontsource/comic-neue/files/comic-neue-latin-700-normal.woff2');

const TITLE = (size) => `${size}px Bangers, sans-serif`;
const BODY = (size) => `bold ${size}px "Comic Neue", sans-serif`;
const W = 1200;
const PAD = 45;
const INK = '#0B0B0F';
const PAPER = '#FFF8E7';
const YELLOW = '#FFD23F';

// Splits text into lines that fit the box
function wrap(ctx, text, width, maxLines) {
  const lines = [];
  for (const paragraph of text.replace(/\n{2,}/g, '\n').split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width <= width) { line = test; continue; }
      if (line) lines.push(line);
      line = '';
      for (const char of word) { // very long words get cut into pieces
        if (ctx.measureText(line + char).width > width) { lines.push(line); line = ''; }
        line += char;
      }
    }
    lines.push(line);
  }
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, -3)}...`;
  }
  return lines;
}

// Big comic lettering with a thick black outline and a drop shadow
function shout(ctx, text, x, y, size, color, maxWidth) {
  ctx.font = TITLE(size);
  while (ctx.measureText(text).width > maxWidth && size > 24) ctx.font = TITLE(size -= 2);
  ctx.lineJoin = 'round';
  ctx.fillStyle = INK;
  ctx.fillText(text, x + 6, y + 6);
  ctx.strokeStyle = INK;
  ctx.lineWidth = Math.max(6, size / 8);
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

// A comic panel: hard shadow, paper, black border
function panel(ctx, x, y, w, h, fill = PAPER) {
  ctx.fillStyle = INK;
  ctx.fillRect(x + 10, y + 10, w, h);
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.strokeRect(x, y, w, h);
}

function label(ctx, text, x, y, color) {
  ctx.font = TITLE(34);
  const w = ctx.measureText(text).width + 36;
  panel(ctx, x, y, w, 50, color);
  ctx.fillStyle = color === YELLOW ? INK : '#FFFFFF';
  ctx.fillText(text, x + 18, y + 37);
}

// Picture cropped to fill a framed panel, slightly tilted
function photo(ctx, image, x, y, w, h, tilt) {
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate((tilt * Math.PI) / 180);
  panel(ctx, -w / 2, -h / 2, w, h, '#FFFFFF');
  const iw = w - 20;
  const ih = h - 20;
  const scale = Math.max(iw / image.width, ih / image.height);
  const sw = iw / scale;
  const sh = ih / scale;
  ctx.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, -iw / 2, -ih / 2, iw, ih);
  ctx.strokeRect(-iw / 2, -ih / 2, iw, ih);
  ctx.restore();
}

function background(ctx, height, color) {
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, W, height);
  const shade = ctx.createLinearGradient(0, 0, W, height);
  shade.addColorStop(0, 'rgba(0,0,0,0.05)');
  shade.addColorStop(1, 'rgba(0,0,0,0.75)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, W, height);

  // speed lines bursting out from behind the picture
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  for (let a = 0; a < Math.PI * 2; a += Math.PI / 18) {
    ctx.beginPath();
    ctx.moveTo(190, 190);
    ctx.arc(190, 190, W + height, a, a + Math.PI / 40);
    ctx.fill();
  }
  // halftone dots, bigger towards the bottom
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  for (let y = 0, row = 0; y < height; y += 18, row++) {
    for (let x = (row % 2) * 9; x < W; x += 18) {
      ctx.beginPath();
      ctx.arc(x, y, 1 + 4 * (y / height) * (x / W), 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/**
 * profile: saved answers. images: { icon: Image, pictures: Image[] }
 * Returns a PNG buffer.
 */
async function drawCard(profile, { username, displayName, color, icon, pictures }) {
  const measure = createCanvas(10, 10).getContext('2d');
  const fit = (text, size, width, max) => {
    measure.font = BODY(size);
    return text ? wrap(measure, text, width, max) : [];
  };

  // 1. measure everything, so the card grows with the text
  const bio = fit(profile.bio, 28, 720, 12);
  const top = Math.max(330, 190 + (bio.length ? bio.length * 36 + 70 : 0));

  const favorites = [['MOVIE', profile.movie], ['SERIES', profile.series], ['CHARACTER', profile.character]]
    .filter(([, value]) => value);
  const hasYn = Boolean(profile.ynName || profile.ynInfo);
  const both = hasYn && favorites.length;
  const ynWidth = both ? 610 : W - PAD * 2;
  const favWidth = both ? W - PAD * 2 - ynWidth - 35 : W - PAD * 2;
  const ynLines = fit(profile.ynInfo, 27, ynWidth - 60, 14);
  const favLines = favorites.map(([title, value]) => [title, fit(value, 28, favWidth - 60, 4)]);
  const ynHeight = hasYn ? 90 + (profile.ynName ? 55 : 0) + ynLines.length * 34 : 0;
  const favHeight = favorites.length
    ? 65 + favLines.reduce((sum, [, lines]) => sum + 44 + lines.length * 33, 0)
    : 0;
  const middle = Math.max(ynHeight, favHeight);

  const picsY = top + (middle ? middle + 60 : 20);
  const height = picsY + (pictures.length ? 320 : 0) + 70;

  // 2. draw
  const canvas = createCanvas(W, height);
  const ctx = canvas.getContext('2d');
  background(ctx, height, color);

  if (icon) photo(ctx, icon, PAD, PAD, 290, 290, -4);

  const textX = 385;
  shout(ctx, (profile.name || displayName).toUpperCase(), textX, 120, 96, YELLOW, W - textX - PAD);
  label(ctx, (profile.pronouns || 'HERO PROFILE').toUpperCase(), textX, 145, INK);

  if (bio.length) {
    panel(ctx, textX, 220, W - textX - PAD, bio.length * 36 + 40);
    ctx.fillStyle = INK;
    ctx.font = BODY(28);
    bio.forEach((line, i) => ctx.fillText(line, textX + 25, 258 + i * 36));
  }

  if (hasYn) {
    panel(ctx, PAD, top + 25, ynWidth, middle);
    label(ctx, 'MY Y/N', PAD + 20, top, '#C8102E');
    let y = top + 100;
    if (profile.ynName) {
      shout(ctx, profile.ynName, PAD + 30, y + 10, 48, YELLOW, ynWidth - 60);
      y += 60;
    }
    ctx.fillStyle = INK;
    ctx.font = BODY(27);
    ynLines.forEach((line, i) => ctx.fillText(line, PAD + 30, y + i * 34));
  }

  if (favorites.length) {
    const x = both ? PAD + ynWidth + 35 : PAD;
    panel(ctx, x, top + 25, favWidth, middle);
    label(ctx, 'FAVORITES', x + 20, top, '#1D4ED8');
    let y = top + 100;
    for (const [title, lines] of favLines) {
      ctx.fillStyle = '#C8102E';
      ctx.font = TITLE(30);
      ctx.fillText(title, x + 30, y);
      ctx.fillStyle = INK;
      ctx.font = BODY(28);
      lines.forEach((line, i) => ctx.fillText(line, x + 30, y + 34 + i * 33));
      y += 44 + lines.length * 33;
    }
  }

  if (pictures.length) {
    const gap = 30;
    const w = (W - PAD * 2 - gap * (pictures.length - 1)) / pictures.length;
    pictures.forEach((image, i) => {
      photo(ctx, image, PAD + i * (w + gap), picsY + 10, w, 290, i % 2 ? 2 : -2);
    });
  }

  shout(ctx, `@${username}`, PAD, height - 28, 34, '#FFFFFF', 500);
  ctx.textAlign = 'right';
  shout(ctx, 'MAKE YOURS: /CARD HELP', W - PAD, height - 28, 34, YELLOW, 550);
  ctx.textAlign = 'left';

  // outer frame
  ctx.strokeStyle = INK;
  ctx.lineWidth = 18;
  ctx.strokeRect(9, 9, W - 18, height - 18);

  return canvas.encode('png');
}

module.exports = { drawCard, loadImage };