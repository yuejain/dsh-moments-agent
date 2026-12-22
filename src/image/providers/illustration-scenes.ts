import { createHash } from 'node:crypto';

export type IllustrationScene = 'lake' | 'city' | 'forest';

export const SCENE_NAMES = { lake: '暮色山湖', city: '雨夜街景', forest: '林间小径' } as const;

export function identifyScene(prompt: string): IllustrationScene | null {
  if (/雨夜|夜雨|雨中街景|雨后街|雨中的街|城市夜景|rainy (city|street)|city (at night|in the rain)/i.test(prompt)) return 'city';
  if (/森林|林间|林中|松林|杉林|林地|forest|woodland/i.test(prompt)) return 'forest';
  if (/山湖|湖泊|湖水|湖畔|湖面|山间湖|海岸|河岸|湖边|mountain lake|lakeside|lake shore/i.test(prompt)) return 'lake';
  return null;
}

function seededRandom(prompt: string): () => number {
  let seed = createHash('sha256').update(prompt).digest().readUInt32BE(0);
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function lake(random: () => number): string {
  const sun = 480 + Math.round(160 * random());
  const sky = '<rect width="1000" height="1000" fill="#eac7a2"/>';
  const hills = [
    '<path fill="#baa5a0" d="M0 454Q97 401 154 428T289 408Q346 360 399 387T515 376Q575 323 624 358T729 366Q798 306 862 355T1000 368V610H0Z"/>',
    '<path fill="#8a9190" d="M0 475Q89 418 152 444T278 455Q338 426 394 448T493 446Q562 394 641 426T744 427Q826 362 910 406L1000 385V618H0Z"/>',
    '<path fill="#586e6d" d="M0 493Q80 457 175 482T321 496Q395 468 432 489Q472 511 539 482T684 469Q766 461 821 432T951 421L1000 406V605H0Z"/>',
    '<path fill="#344f52" d="M0 482Q93 490 157 506T295 517L389 531Q259 536 174 530T0 529Z M660 522Q779 492 833 489Q903 484 1000 451V533H660Z"/>',
  ].join('');
  const ripples: string[] = [];
  for (let i = 0; i < 310; i++) {
    const x = Math.round(random() * 1000);
    const y = 540 + Math.round(random() * 390);
    const lit = Math.abs(x - sun) < (y - 492) * .38 && random() > .15;
    const length = 4 + Math.round(random() * (y - 460) / 8);
    ripples.push('<path stroke="' + (lit ? '#f7d49b' : '#4c7775') + '" opacity="' + (lit ? '.76' : '.32') +
      '" d="M' + x + ' ' + y + 'q' + Math.round(length / 2) + ' -2 ' + length + ' 0"/>');
  }
  const reeds: string[] = [];
  for (let i = 0; i < 120; i++) {
    const x = Math.round(random() * 1200) - 100;
    const bank = 846 + Math.round(48 * Math.sin(x / 159));
    const h = Math.round(17 + random() * 106);
    const bend = Math.round(8 + random() * 34);
    reeds.push('<path d="M' + x + ' ' + bank + 'q0 -' + Math.round(h / 2) + ' ' + bend + ' -' + h +
      '" fill="none" stroke="#324e4a" stroke-width="2"/><ellipse fill="#584c3f" cx="' + (x+bend) + '" cy="' +
      (bank-h) + '" rx="2.8" ry="10" transform="rotate(21 ' + (x+bend) + ' ' + (bank-h) + ')"/>');
  }
  return sky + '<circle cx="' + sun + '" cy="393" r="69" fill="#fbd78d"/>' +
    '<rect y="526" width="1000" height="474" fill="#96afa0"/>' + hills +
    '<g fill="none" stroke-width="2">' + ripples.join('') + '</g>' + reeds.join('') +
    '<path fill="#304943" d="M0 845Q76 866 145 881T315 889Q420 874 493 851T648 806Q757 787 834 808T1000 848V1000H0Z"/>';
}

function forest(random: () => number): string {
  const layers = ['<rect width="1000" height="1000" fill="#e6dbba"/><circle cx="588" cy="302" r="85" fill="#f6e8c0"/>'];
  for (const [layer, color] of ['#a8b5a0', '#798f78', '#506d5d', '#344f49'].entries()) {
    let x = -80;
    while (x < 1050) {
      const y = 470 + layer * 94 + Math.round(random() * 50);
      const h = Math.round(100 + (layer + 1) * 50 + random() * 105);
      const w = Math.round(h * .30);
      const d = 'M0 0l-' + w*.58 + ' ' + h*.44 + 'h' + w*.23 + 'l-' + w*.42 + ' ' + h*.28 +
        'h' + w*.25 + 'L-' + w + ' ' + h + 'Q0 ' + (h*.91) + ' ' + w + ' ' + h +
        'L' + w*.52 + ' ' + h*.72 + 'h' + w*.25 + 'L' + w*.35 + ' ' + h*.44 + 'h' + w*.23 + 'Z';
      layers.push('<path transform="translate(' + x + ',' + (y-h) + ')" fill="' + color + '" d="' + d + '"/>');
      x += 45 + Math.round(random() * 60);
    }
    layers.push('<path fill="' + color + '" d="M0 ' + (478+layer*93) + 'q260 -33 540 8t460 -15V1000H0Z"/>');
  }
  layers.push('<path fill="#c7a477" d="M504 744q142 42 25 84Q366 894 300 1000h366q16 -65 -87 -111Q519 857 582 820q55 -45 -78 -76Z"/>');
  return layers.join('');
}

function city(random: () => number): string {
  const parts = ['<rect width="1000" height="1000" fill="#64677d"/><circle cx="699" cy="312" r="56" fill="#ddbc92"/>'];
  for (const [layer, color] of ['#565769', '#393f51', '#282f40'].entries()) {
    let x = -50;
    while (x < 1020) {
      const w = 51 + Math.round(random()*99);
      const y = Math.round(305 + 73*layer + random()*135);
      parts.push('<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + (695-y) + '" fill="' + color + '"/>');
      for(let row=y+16;row<680;row+=22) for(let col=x+9;col<x+w-9;col+=18) {
        if(random()<.20) parts.push('<rect x="' + col + '" y="' + row + '" width="7" height="10" fill="#dcaa74"/>');
      }
      x+=w+3;
    }
  }
  parts.push('<rect y="687" width="1000" height="313" fill="#424857"/>');
  for(let j=0;j<19;j++) {
    const x=Math.round(random()*1000);
    for(let i=0;i<12;i++) {
      const y=690+Math.round(random()*208);
      parts.push('<path opacity=".64" stroke="#bc906c" stroke-width="2" d="M' + x + ' '+y+'h'+(1+Math.round(random()*26))+'"/>');
    }
  }
  for(let j=0;j<190;j++) {
    const x=Math.round(random()*1010), y=Math.round(random()*940);
    parts.push('<path stroke="#dce3db" opacity=".23" d="M' +x+' '+y+'l-3 12"/>');
  }
  return parts.join('');
}

export function renderScene(scene: IllustrationScene, prompt: string, width: number, height: number): Buffer {
  const random = seededRandom(prompt);
  const artwork = { lake, forest, city }[scene](random);
  // Only internally drawn paths are interpolated. Prompts never become SVG markup or file references.
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height +
    '" viewBox="0 0 1000 1000" preserveAspectRatio="xMidYMid slice">' + artwork + '</svg>';
  return Buffer.from(svg);
}
