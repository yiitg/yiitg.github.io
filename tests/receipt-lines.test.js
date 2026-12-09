const assert=require('node:assert/strict');
const S=require('../js/receipt-lines.js');
const cases=[
  [
    "agrimar",
    "2 ADET X 549,99 TL\nBESTA ALİ HAN ET DÖNER 700 %5 *1.099,98\nSOLO YÜZEY TEMİZLEME HAVLU %5 *109,99\nGÜNBEY 30 LU YUMURTA %0 *379,99\n2 ADET X 54,99 TL\nOSHEE BLACK TEA PEACH ZERO %10 *109,98\nŞİNİTZEL ADET %5 *89,99\nİNDİRİM %90 *-80,99\n2 ADET X 99,99 TL\nBULGUR KÖFTESİ ADET %10 *199,98\nİNDİRİM %90 *-179,98\n3 ADET X 29,99 TL\nPATATES KÖFTE ADET %5 *89,97\nİNDİRİM %90 *-80,97\n0,115 KİLOGRAM X 474,99 TL\nPATATES KIZARTMASI %0 *54,62\nİNDİRİM %90 *-49,16\nTOPKDV *70,29\nTOPLAM *1.743,40",
    [
      109998,
      10999,
      37999,
      10998,
      900,
      2000,
      900,
      546
    ],
    174340
  ],
  [
    "macro",
    "6853245220238\nMANTAR KAYIN PAKET %0 *249,99\n8699141059125\nSOLEN LUPPO KEK %10 *124,99\n8690565030585\nPINAR PROTEIN SUT VA %10 *149,99\n2200000071873\nMACRO ALISVERIS POSE %5 *4,00\n8692038617002\nQUICK SIVI BUL. DET. %5 *139,99\n8697420530662\nULTRA COMPACT HAND W %5 *69,99\n8690784311557\nRAID SINEK SAVAR 300 %16 *209,99\n8690982016070\nCARREFOUR BULASIK SU %16 *84,99\nTOPKDV *75,88\nTOPLAM *1.033,93\nKREDI KARTI *1.033,93",
    [
      24999,
      12499,
      14999,
      400,
      13999,
      6999,
      20999,
      8499
    ],
    103393
  ],
  [
    "kas",
    "KOOP VISNE NEKTARI 1LT %10 *166,99\n#8692005050108#\nARCHERS 70CL %20 *759,00\n#5010103926379#\nTOPKDV *141,68\nTOPLAM *925,99",
    [
      16699,
      75900
    ],
    92599
  ],
  [
    "weight",
    "2901814\n2.435 KG x 54,90 TL/KG\nPORTAKAL WASHINGTON %0 *133,68\n8683052622929\nIDEAL SU 1.5 LT %0 *32,99\n8697410473481\nCAY SUZGECI TEL %16 *24,99\nTOPKDV *3,45\nTOPLAM *191,66\nKREDI KARTI *191,66",
    [
      13368,
      3299,
      2499
    ],
    19166
  ],
  [
    "ocr-agrimar",
    "2 ADET X 549,99 TL\nBESTA ALİ HAN ET DÖNER 700 X5 O #1.099,98\n« SOLO YÜZEY TEMİZLEME HAVLU X5 *109,99\nö İ GÜNBEY 30 LU YUMURTA X0 *379,99 |\nMM 2001X5499 |,\n| OSHEE BLACK TEA PEACH ZERO 10 O *109,98\nŞİNİTZEL ADET Y5 #89, 99\n” İNDİRİM 90 *-80,99\npm... 2 ADET X 99,99 TL\nN | BULGUR KÖFTESİ ADET X10 O *199,98\nİNDİRİM 490 *-179,98 fi”\n3 ADET X 29,99 TL\nPATATES KÖFTE ADET X5 *89,97\nİNDİRİM 490 *-80,97\n0,115 KİLOGRAM X 474,99 TL\nPATATES KIZARTMASI 40 *54,62 5“\nİNDİRİM X90 *-49,16 ..i\no 4 TOPKDV *70,29 “»\nv TOPLAM il b iy €\nKREDI KARTI *1.743,40 .",
    [
      109998,
      10999,
      37999,
      10998,
      900,
      2000,
      900,
      546
    ],
    174340
  ],
  [
    "ocr-macro",
    "MANTAR KAYIN PAKET x0 «249,99\nSOLEN LUPPO KEK X10 “124,99\nPINAR PROTETN SUT VA (O şip x149,99\nMACRO ALISVERIS POSE (45 x4,00\nOUTOK SIVI BUL, DET. o $5 x139/99\nULTRA COMPACT HAND MW &5 x69,99\nRAE SINEK SAVAR 300 X16 209,99\nDARREFDUR BULASIK SU OX16 4 x84,99ğ\nTOPLAM *1.033,93",
    [
      24999,
      12499,
      14999,
      400,
      13999,
      6999,
      20999,
      8499
    ],
    103393
  ],
  [
    "ocr-kas",
    "KOOP VISNE NEKTARI 1ILT 410 * 166,99\n#8692005050108# e\nARLHERS 70CL 420 *759,00\n#5010103926379# |",
    [
      16699,
      75900
    ],
    null
  ],
  [
    "ocr-weight",
    "2901814\nBS KG x5490TI/ç\nPORTAKAL WASHİNGTON 20 x133,68\n8683052622929\nDEALSU 5 LT 20 x32.99\nCAY SUZGET X16 x24,99\nPKDV 59. a5\nOP 4 “Ol 6G",
    [
      13368,
      3299,
      2499
    ],
    null
  ]
];
for(const [name,text,expected,total] of cases){const p=S.parse(text);assert.deepEqual(p.items.map(i=>i.total),expected,name);assert.equal(p.total,total,name);assert(p.items.every(i=>i.qty===1&&i.unit===null&&i.kdv===null));console.log('ok '+name);}
assert.equal(S.parse(cases[3][1]).items[0].raw,'PORTAKAL WASHINGTON');
console.log(cases.length+' receipt cases passed');

const extra=[
 ['OCR discount label digit substitution', 'SINITZEL %5 *89,99\n1ND1R1M %90 *-80,99\nTOPLAM *9,00', 900,0],
 ['OCR discount missing one letter', 'SINITZEL %5 *89,99\nINDIRM %90 *80,99\nTOPLAM *9,00',900,0],
 ['discount split across lines', 'SINITZEL %5 *89,99\nİNDİRİM %90\n*-80,99\nTOPLAM *9,00',900,0],
 ['unreadable discount is visible', 'SINITZEL %5 *89,99\nİNDİRİM %90 *??,??\nTOPLAM *9,00',8999,1],
 ['unlabeled negative amount is not a product', 'SINITZEL %5 *89,99\n*-80,99\nTOPLAM *9,00',8999,1],
 ['unreadable discount cannot carry over to next product', 'SINITZEL %5 *89,99\nİNDİRİM %90\nEKMEK %5 *10,00\nTOPLAM *19,00',8999,1]
];
for(const [name,txt,expected,unresolved] of extra){const p=S.parse(txt);assert.equal(p.items[0].total,expected,name);assert.equal(p.unparsed.filter(u=>u.kind==='discount').length,unresolved,name);console.log('ok '+name);}
const bad=S.parse('SINITZEL %5 *89,99\nTOPLAM *9,00');
const better=S.parse('SINITZEL %5 *89,99\nİNDİRİM %90 *-80,99');
assert.equal(S.choose([bad,better]).items[0].total,900);
console.log('ok cross-pass receipt total');
