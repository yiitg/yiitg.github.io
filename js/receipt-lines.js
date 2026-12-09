/* PayShare: receipt price-line extraction; never invent amounts. */
(function(root,factory){ if(typeof module==='object'&&module.exports)module.exports=factory();else root.ReceiptLines=factory(); })(typeof self!=='undefined'?self:this,function makeSimple(){
 const fold=s=>String(s||"").toLocaleUpperCase("tr").normalize("NFD").replace(/[\u0300-\u036f]/g,"");
 const price="[\\-−–]?\\s*(?:[0-9OBIlS]{1,3}(?:\\s*[.,]\\s*[0-9OBIlS]{3})+|[0-9OBIlS]+)\\s*[,./ ]\\s*[0-9OBIlS]{2}";
 const suffix="(?:\\s*[|.,'\"“”’!()\\-]*\\s*(?:[\\p{L}]{1,3}|[0-9][\"“”'])?)?\\s*[|.,'\"“”’!()\\-]*\\s*$";
 const marked=new RegExp("[＊*#×xX«»“”\"'¥£+]\\s*("+price+")"+suffix,"iu");
 const plain=new RegExp("(?:^|\\s)("+price+")"+suffix,"iu");
 const tax=/(?:\s+|^)[(%％xX¥$#*kKYyVv&234]?\s*(?:0|1|5|8|9|10|16|18|20)\s*$/i;
 function cents(s){const x=s.replace(/[Oo]/g,"0").replace(/[Bb]/g,"8").replace(/[Il]/g,"1").replace(/[Ss]/g,"5");const d=x.replace(/\D/g,"");return d.length>=3&&d.length<=11?Number(d)*(/^\s*[-−–]/.test(x)?-1:1):null;}
 function extract(line,allowPlain=false){const m=line.match(marked)||(allowPlain?line.match(plain):null);return m?{value:cents(m[1]),head:line.slice(0,m.index),marked:!!line.match(marked)}:null;}
 function nameOf(head){
  let s=head.trim().replace(/(?:\s+[oO0|()]+)+\s*$/,"").trim();
  s=s.replace(/(?:\s+|^)[(]*[%％xX¥$#*kKYyVv&234]\s*(?:0|1|5|8|9|10|16|18|20)\s*$/i,"").replace(/\s+(?:0|5|10|16|18|20)\s*$/,"");
  return s.replace(/^[^\p{L}\d]+/u,"").replace(/[\s|.,:;*#«»“”"'(]+$/g,"").trim();
 }
 // Recognize common OCR variants of the discount label, without treating a product name as a discount.
 function discountLabel(s){
  const f=fold(s).replace(/[1|!]/g,"I").replace(/0/g,"O");
  const head=f.split(/[%＊*#×xX]/)[0];
  const words=head.match(/[A-Z]{2,}/g)||[];
  const target="INDIRIM";
  function near(w){
   if(w===target)return true;
   if(Math.abs(w.length-target.length)>1)return false;
   if(w.length===target.length)return [...w].filter((c,i)=>c!==target[i]).length<=1;
   const a=w.length>target.length?w:target,b=w.length>target.length?target:w;
   return [...a].some((_,i)=>a.slice(0,i)+a.slice(i+1)===b);
  }
  const first=words[0]||"";
  return first===target||((first.length>=6&&first.length<=8)&&near(first))||
    (words.length>=2&&words[0].length>=3&&near(words[0]+words[1]));
 }
 function discountAmountOnly(s){
  return /^[\s*#×xX«“"'¥£+\-−–0-9OBIlS.,/|]+$/iu.test(s);
 }
 function parse(text){
  const lines=String(text||"").split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const p={merchant:null,date:null,time:null,receiptNo:null,total:null,totalKdv:null,items:[],unparsed:[],lines,source:"ocr"};
  let ended=false,last=null,payment=null,footerPending=false,pendingDiscount=null;
  function unresolved(d){p.unparsed.push({text:d.text,amount:null,kind:'discount'});}
  function applyDiscount(item,value,text){if(item&&value!==0&&Math.abs(value)<=item.total){item.total-=Math.abs(value);item.discount=(item.discount||0)+Math.abs(value);return true;}unresolved({text});return false;}
  for(const raw of lines){
   const f=fold(raw),line=raw.replace(/^[\s|"'“”«».,:;—–_]+/,"");
   if(!p.date){const d=raw.match(/\b(\d{2})[/.](\d{2})[/.](20\d{2})\b/);if(d)p.date=`${d[3]}-${d[2]}-${d[1]}`;}
   if(!p.merchant&&/^[\p{L}\s.]+(?:LTD|MARKET|TRADING)\b/iu.test(line))p.merchant=line;
   if(pendingDiscount){
    const a=discountAmountOnly(raw)?extract(raw,true):null;
    if(a&&a.value!=null){applyDiscount(pendingDiscount.item,a.value,pendingDiscount.text+" "+raw);pendingDiscount=null;continue;}
    unresolved(pendingDiscount);pendingDiscount=null;
   }
   const totalLabel=/\b(?:TOPLAM|T0PLAM|WOPLAM)\b/.test(f)&&!/\b(?:ARA|KDV|TUTARI)\b/.test(f);
   const taxLabel=/\b(?:TOPKDV|TOPKD[VY]|PKDV|FOPKDV|TOPKDY)\b/.test(f);
   const payLabel=/\b(?:KREDI|KARTI|NAKIT|ODEME)\b/.test(f);
   if(totalLabel||taxLabel||payLabel||/\b(?:KDV TUTARI|TESEKKUR|EKU NO|Z NO)\b/.test(f)){
    ended=true;last=null;const a=extract(raw,true);
    if(totalLabel){if(a&&a.value>0)p.total=a.value;else footerPending=true;}
    if(payLabel&&a&&a.value>0)payment=a.value;continue;
   }
   if(ended){if(footerPending&&/^[\s*#xX«“"0-9.,]+$/.test(raw)){const a=extract(raw,true);if(a&&a.value>0){p.total=a.value;footerPending=false;}}continue;}
   // A price-only negative amount is not a product; require a recognizable discount label
   // before automatically assigning it to a previous item.
   if(!ended && discountAmountOnly(raw)){
    const a=extract(raw,true);
    if(a&&a.value<0){unresolved({text:raw});continue;}
   }
   if(/^[\s#*|0-9.,-]+$/.test(raw)||/\b(?:TARIH|SAAT|FIS\s*NO|V\.?\s*NO|KAMPUSU)\b/.test(f)||/^[#|]?\d{7,}[#|]?(?:\s+\S{1,2})?$/.test(raw))continue;
   // A quantity line begins with a number or ends in TL; an item's name may itself end in ADET.
   if(/\b(?:ADET|ADE|DET|KILOGRAM|KILO|KG|GRAM|GR|LITRE|LT)\s*[xX×]+\s*\d/i.test(f)&&(/^[\s\d.,Z]+(?:ADET|ADE|DET|KILOGRAM|KILO|KG|GRAM|GR|LITRE|LT)/i.test(f)||/\bT[L I]\b/i.test(f))||/^\s*[\d.,Z]+\s*[xX×]\s*\d/.test(f)||/\bTL\s*\/\s*KG\b/.test(f))continue;
   const discount=discountLabel(line);
   const a=extract(line,true);
   if(discount){
    if(a&&a.value!=null)applyDiscount(last,a.value,raw);
    else pendingDiscount={item:last,text:raw};
    continue;
   }
   if(!a||a.value==null){if(/\*\s*[-−]?\s*\d/.test(line)){p.unparsed.push({text:raw,amount:null});last=null;}continue;}
   if(a.value<0){unresolved({text:raw});continue;}
   if(!a.marked&&!tax.test(a.head)){if(/\p{L}{3}/u.test(a.head))p.unparsed.push({text:raw,amount:null});continue;}
   const name=nameOf(a.head);
   if(!/\p{L}{3}/u.test(name)||/\b(?:TOPLAM|TOPKDV|KDV TUTARI|KREDI|KARTI|NAKIT)\b/.test(fold(name)))continue;
   last={raw:name,name:null,qty:1,unit:null,unitLabel:"",weight:false,total:a.value,kdv:null,flags:a.marked?[]:["amount-low"],alt:null,simple:true};
   p.items.push(last);
  }
  if(pendingDiscount)unresolved(pendingDiscount);
  if(p.total==null&&payment!=null)p.total=payment;
  return p;
 }
 function choose(list){
  const totals=[...new Set(list.map(p=>p.total).filter(v=>v!=null))];
  const candidates=list.map(p=>p.total==null&&totals.length===1?{...p,total:totals[0]}:p);
  const score=p=>{const sum=p.items.reduce((s,i)=>s+i.total,0);const unresolved=p.unparsed.filter(u=>u.kind==="discount").length;return (p.items.length?0:-10000)+(p.total!=null?(sum===p.total?10000:-Math.min(500,Math.abs(sum-p.total)/100)):0)+p.items.length*10-p.unparsed.length*5-unresolved*40-p.items.filter(i=>i.flags.length).length*2;};
  return candidates.sort((a,b)=>score(b)-score(a))[0]||parse("");
 }
 return {parse,choose};
});
