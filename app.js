"use strict";
const by = id => document.getElementById(id);
const profile = by("profile"), period = by("period"), client = by("client");
const storageKey = "painel-roi-v1";
let data = { clients: [], logo: "" }, selected = "";
try { const saved = localStorage.getItem(storageKey); if (saved) data = JSON.parse(saved); } catch {}
const keys = ["investment","sales","ticket","cost","baseline","interactions","routes","calls","messages"];
const optional = keys.slice(4);
const money = n => n.toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
const pct = n => n.toLocaleString("pt-BR",{maximumFractionDigits:1})+"%";
const monthName = m => new Intl.DateTimeFormat("pt-BR",{month:"long",year:"numeric",timeZone:"UTC"}).format(new Date(m+"-01T00:00:00Z"));
const current = () => data.clients.find(c => c.id === selected);
const status = msg => { by("status").textContent = msg; };
const escapeHtml = value => String(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const logoOk = s => typeof s === "string" && (s === "" || /^data:image\/(png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(s)) && s.length < 1400000;
function persist(next, msg) {
  try { localStorage.setItem(storageKey,JSON.stringify(next)); data=next; status(msg); return true; }
  catch { status("O navegador não conseguiu salvar. Exporte um backup antes de sair."); return false; }
}
function calculate(r) {
  const revenue=r.sales*r.ticket, margin=r.sales*(r.ticket-r.cost), net=margin-r.investment;
  const incremental=r.baseline===null?null:((r.sales-r.baseline)*(r.ticket-r.cost)-r.investment)/r.investment*100;
  return {revenue,margin,net,roi:net/r.investment*100,incremental};
}
function valid(r) {
  return r && typeof r.month==="string" && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(r.month) &&
    keys.every((k,i)=>optional.includes(k)&&r[k]===null || Number.isFinite(r[k])&&r[k]>=0&&r[k]<=1e9&&([1,4,5,6,7,8].includes(i)?Number.isInteger(r[k]):true)) && r.investment>0;
}
function readRecord(){
  const fields=new FormData(period), r={month:fields.get("month")};
  for(const key of keys) r[key]=fields.get(key)==="" ? null : Number(fields.get(key));
  return valid(r)?r:null;
}
function metric(label,value,color){return '<div class="card" style="--accent:'+color+'">'+label+'<strong>'+value+'</strong></div>';}
function bar(label,value,scale,color,formatted){
  return '<div class="barrow"><div class="barlabel"><span>'+label+'</span><strong>'+formatted+'</strong></div><div class="track" aria-hidden="true"><div class="fill" style="width:'+Math.abs(value)/scale*100+'%;background:'+color+'"></div></div></div>';
}
function result(r){
  const c=calculate(r), scale=Math.max(1,r.investment,Math.abs(c.margin));
  const signals=[["Interações",r.interactions],["Rotas",r.routes],["Chamadas",r.calls],["Mensagens",r.messages]].filter(([,v])=>v!==null);
  return '<div class="metrics">'+metric("ROI do canal",pct(c.roi),c.roi<0?"#ea4335":"#34a853")+metric("Receita estimada",money(c.revenue),"#4285f4")+metric("Saldo após investimento",money(c.net),c.net<0?"#ea4335":"#fbbc05")+'</div>'+
    bar("Investimento",r.investment,scale,"#4285f4",money(r.investment))+bar("Margem antes do investimento",c.margin,scale,c.margin<0?"#ea4335":"#34a853",money(c.margin))+
    '<p><small>ROI = (margem dos atendimentos − investimento) ÷ investimento × 100.</small></p>'+
    (c.incremental===null?'<p><small>Informe a média anterior para estimar o ROI dos atendimentos adicionais.</small></p>':'<p><strong>ROI incremental estimado: '+pct(c.incremental)+'</strong><small>Usa a diferença de atendimentos em relação à base informada e a margem média atual. A comparação não comprova causalidade.</small></p>')+
    (signals.length?'<p><small>Sinais de interesse: '+signals.map(([l,v])=>l+' '+v).join(' · ')+'</small></p>':'');
}
function showResult(){
  const r=readRecord();
  by("result").innerHTML=r?result(r):"";
  by("hint").hidden=!!r;
  by("pdf").disabled=!(r&&current());
}
function loadPeriod(r){
  period.reset();
  if(r) for(const k of ["month",...keys]) period.elements[k].value=r[k]??"";
  showResult();
}
function showHistory(){
  const records=[...(current()?.records||[])].sort((a,b)=>b.month.localeCompare(a.month));
  const scale=Math.max(1,...records.map(r=>Math.abs(calculate(r).roi)));
  by("trend").innerHTML=records.slice(0,6).reverse().map(r=>{const roi=calculate(r).roi;return bar(monthName(r.month),roi,scale,roi<0?"#ea4335":"#34a853",pct(roi));}).join("");
  by("history").innerHTML=records.length?'<table><thead><tr><th>Mês</th><th>ROI</th><th>Saldo</th><th>Ação</th></tr></thead><tbody>'+records.map(r=>'<tr><td>'+monthName(r.month)+'</td><td>'+pct(calculate(r).roi)+'</td><td>'+money(calculate(r).net)+'</td><td><button data-month="'+r.month+'">Abrir</button></td></tr>').join("")+'</tbody></table>':'<p>Nenhum mês salvo para este cliente.</p>';
}
function render(){
  client.replaceChildren(new Option("Selecione ou cadastre", ""),...data.clients.map(c=>new Option(c.company+" · "+c.person,c.id)));
  client.value=selected;
  by("brand").hidden=!data.logo;
  if(data.logo) by("brand").src=data.logo; else by("brand").removeAttribute("src");
  by("removeLogo").disabled=!data.logo;
  showHistory(); showResult();
}
function openClient(id){
  selected=id;profile.reset();const c=current();
  if(c){profile.elements.person.value=c.person;profile.elements.company.value=c.company;}
  loadPeriod(c?.records.slice().sort((a,b)=>b.month.localeCompare(a.month))[0]);render();
}
profile.addEventListener("submit",e=>{
  e.preventDefault();
  const person=profile.elements.person.value.trim(),company=profile.elements.company.value.trim();
  if(!person||!company){status("Preencha o nome e a empresa.");return;}
  const next=structuredClone(data),existing=next.clients.find(c=>c.id===selected),id=existing?.id||crypto.randomUUID();
  if(existing) Object.assign(existing,{person,company});else next.clients.push({id,person,company,records:[]});
  if(persist(next,"Cadastro salvo.")){selected=id;render();}
});
period.addEventListener("input",showResult);
period.addEventListener("submit",e=>{
  e.preventDefault();const r=readRecord(),next=structuredClone(data),c=next.clients.find(item=>item.id===selected);
  if(!c||!r){status(c?"Confira os valores do mês.":"Salve o cadastro do cliente primeiro.");return;}
  const i=c.records.findIndex(item=>item.month===r.month);
  if(i<0)c.records.push(r);
  else {if(!confirm("Atualizar o lançamento de "+monthName(r.month)+"?"))return;c.records[i]=r;}
  if(persist(next,"Mês salvo no histórico."))render();
});
client.onchange=()=>openClient(client.value);
by("newClient").onclick=()=>{openClient("");profile.elements.person.focus();};
by("clear").onclick=()=>{loadPeriod();period.elements.month.focus();};
by("history").onclick=e=>{const m=e.target.dataset.month;if(m){loadPeriod(current().records.find(r=>r.month===m));period.scrollIntoView({block:"nearest"});}};
by("logo").onclick=()=>by("logoFile").click();
by("logoFile").onchange=async e=>{
  const file=e.target.files[0];e.target.value="";if(!file)return;
  if(!/^image\/(png|jpeg|webp)$/.test(file.type)||file.size>1000000){status("Use uma imagem PNG, JPEG ou WebP de até 1 MB.");return;}
  const reader=new FileReader();
  reader.onload=()=>{if(logoOk(reader.result)&&persist({...data,logo:reader.result},"Logo salva."))render();};
  reader.onerror=()=>status("Não foi possível abrir a imagem.");reader.readAsDataURL(file);
};
by("removeLogo").onclick=()=>{if(persist({...data,logo:""},"Logo removida."))render();};
by("backup").onclick=()=>{
  const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:"application/json"}));a.download="painel-roi-backup.json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};
by("restore").onclick=()=>by("backupFile").click();
by("backupFile").onchange=async e=>{
  const file=e.target.files[0];e.target.value="";if(!file)return;
  try {
    if(file.size>5000000)throw Error();
    const next=JSON.parse(await file.text());
    if(!logoOk(next.logo)||!Array.isArray(next.clients)||!next.clients.every(c=>c&&typeof c.id==="string"&&c.id&&[c.person,c.company].every(s=>typeof s==="string"&&s.trim()&&s.length<=100)&&Array.isArray(c.records)&&c.records.every(valid)&&new Set(c.records.map(r=>r.month)).size===c.records.length)||new Set(next.clients.map(c=>c.id)).size!==next.clients.length)throw Error();
    if(confirm("Substituir os dados deste navegador pelo backup?")&&persist(next,"Backup restaurado."))openClient("");
  }catch{status("Arquivo de backup inválido.");}
};
function downloadReport(r, clientData) {
  const c = calculate(r);
  const image = new Image();
  const create = () => {
    const sheet = document.createElement("canvas");
    sheet.width = 1240; sheet.height = 1754;
    const ctx = sheet.getContext("2d");
    const box = (x,y,w,h,color) => {ctx.fillStyle=color;ctx.fillRect(x,y,w,h);};
    const text = (value,x,y,size,color="#17253d",weight=500,width=1050) => {
      ctx.fillStyle=color;ctx.font=weight+" "+size+"px Arial";ctx.fillText(value,x,y,width);
    };
    box(0,0,1240,1754,"#f5f7fb");box(0,0,1240,380,"#101d33");
    ["#4285f4","#34a853","#fbbc05","#ea4335"].forEach((color,i)=>box(i*310,0,310,10,color));
    text("RELATÓRIO MENSAL  /  RETORNO DO INVESTIMENTO",76,102,22,"#a7c5ff",700,760);
    text(clientData.company,76,204,70,"#ffffff",700);
    text(clientData.person+"  •  "+monthName(r.month),76,272,30,"#c9d7ed");
    if(image.naturalWidth){
      const f=Math.min(190/image.naturalWidth,78/image.naturalHeight);
      box(937,61,227,107,"#fff");ctx.drawImage(image,950,74,image.naturalWidth*f,image.naturalHeight*f);
    }
    const tiles=[["ROI DO CANAL",pct(c.roi),c.roi<0?"#c9362b":"#137743"],["RECEITA ESTIMADA",money(c.revenue),"#245fc2"],["SALDO FINAL",money(c.net),c.net<0?"#c9362b":"#936000"]];
    tiles.forEach(([label,value,color],i)=>{const x=76+i*369;box(x,424,350,168,"#fff");box(x,424,350,7,color);text(label,x+22,481,20,color,700);text(value,x+22,550,45,"#17253d",700,305);});
    box(76,644,1088,360,"#fff");text("Investimento e margem",110,711,34,"#17253d",700);
    const scale=Math.max(r.investment,Math.abs(c.margin),1);
    [["Investimento",r.investment,"#4285f4"],["Margem antes do investimento",c.margin,c.margin<0?"#ea4335":"#34a853"]].forEach(([label,value,color],i)=>{
      const y=778+i*101;text(label,110,y,24);text(money(value),865,y,24,"#17253d",700,255);
      box(110,y+18,1008,20,"#eaf0f7");box(110,y+18,1008*Math.abs(value)/scale,20,color);
    });
    text("Dados do lançamento",76,1090,34,"#17253d",700);
    text("Atendimentos pagos: "+r.sales+"  •  Ticket médio: "+money(r.ticket),76,1150,26);
    text("Custo direto por atendimento: "+money(r.cost),76,1200,26);
    const signals=[["Interações",r.interactions],["Rotas",r.routes],["Chamadas",r.calls],["Mensagens",r.messages]].filter(([,v])=>v!==null);
    if(signals.length) text(signals.map(([label,v])=>label+": "+v).join("  •  "),76,1260,25,"#4d5e75");
    if(c.incremental!==null){
      text("ROI incremental estimado: "+pct(c.incremental),76,1340,31,"#245fc2",700);
      text("Base anterior: "+r.baseline+" atendimentos mensais. Estimativa com a margem média atual.",76,1385,23,"#4d5e75");
    }
    box(76,1500,1088,2,"#cbd7e7");
    text("ROI = (margem dos atendimentos − investimento) ÷ investimento × 100",76,1563,25,"#4d5e75");
    text("Relatório do mês  /  "+monthName(r.month),76,1650,22,"#4d5e75");
    const jpeg=Uint8Array.from(atob(sheet.toDataURL("image/jpeg",.94).split(",")[1]),ch=>ch.charCodeAt(0));
    const encode=new TextEncoder(), parts=[], offsets=[0];
    let bytes=0;
    const add=value=>{const chunk=typeof value==="string"?encode.encode(value):value;parts.push(chunk);bytes+=chunk.length;};
    const object=(id,...content)=>{offsets[id]=bytes;add(id+" 0 obj\n");content.forEach(add);add("\nendobj\n");};
    add("%PDF-1.4\n");
    object(1,"<< /Type /Catalog /Pages 2 0 R >>");
    object(2,"<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
    object(3,"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Report 4 0 R >> >> /Contents 5 0 R >>");
    object(4,"<< /Type /XObject /Subtype /Image /Width 1240 /Height 1754 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length "+jpeg.length+" >>\nstream\n",jpeg,"\nendstream");
    const drawing="q 595 0 0 842 0 0 cm /Report Do Q\n";
    object(5,"<< /Length "+drawing.length+" >>\nstream\n"+drawing+"endstream");
    const xref=bytes;
    add("xref\n0 6\n0000000000 65535 f \n"+offsets.slice(1).map(n=>String(n).padStart(10,"0")+" 00000 n \n").join("")+"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n");
    const url=URL.createObjectURL(new Blob(parts,{type:"application/pdf"}));
    const link=document.createElement("a");
    link.href=url;link.download="ROI-"+clientData.company.replace(/[^\p{L}\p{N}]+/gu,"-")+"-"+r.month+".pdf";
    document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
    status("PDF gerado.");
  };
  if(data.logo){image.onload=create;image.onerror=create;image.src=data.logo;}else create();
}
by("pdf").onclick=()=>{
  const record=readRecord(), customer=current();
  if(record&&customer)downloadReport(record,customer);
};
openClient(data.clients[0]?.id||"");
