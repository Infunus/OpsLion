/* Render the frozen tree. The HTML is exclusively a review surface. */
function renderNative(data) {
  const root = document.getElementById("article");
  const byPath = new Map(data.nodes.map(n => [JSON.stringify(n.path), n]));
  const coverage = {}, ranks = {supported:0, approximate:1, unsupported:2};
  const rank = (a,b) => ranks[a] >= ranks[b] ? a : b;
  const create = name => document.createElement(name);
  const knownConstraints = new Set(["childLayout","opMenu","pose","themeColors","fixedSize","containerUsage","frozen"]);
  const theme = {"tn-default-color":"transparent","tn-default-text-color":"inherit"};
  function apply(el, style, report) {
    for (const [key,value] of Object.entries(style || {})) {
      if (value === null || value === "") continue;
      if (key === "paragraphMargin") {
        const n=parseFloat(value);
        if (Number.isFinite(n)) el.style.setProperty("--paragraph-gap",n+"px");
        continue;
      }
      if (key === "baseViewHeight") continue; // authoring reference height, not a CSS min-height
      const name=key.replace(/[A-Z]/g,c=>"-"+c.toLowerCase());
      let val=theme[value] ?? String(value);
      val=val.replace(/url\((['"]?)\/\//g,"url($1https://");
      if (CSS.supports(name,val)) el.style.setProperty(name,val);
      else { report.issues.push(key+"="+String(value).slice(0,100));report.status=rank(report.status,"approximate"); }
    }
  }
  function render(obj,path,parentStatus="supported") {
    const node=byPath.get(JSON.stringify(path));
    const report={id:node?.id,path,status:parentStatus,issues:[],owner:node?.owner,origin:node?.origin};
    if(parentStatus!=="supported")report.issues.push("祖先布局为 "+parentStatus);
    if(node)coverage[node.id]=report;
    const comp=obj._comp, type=comp?"component":obj.type;
    const el=create(type==="image"?"img":type==="classic-table"?"table":type==="component"&&Array.isArray(obj.tds)?"tr":"div");
    if(node)el.dataset.opslionNode=node.id;
    el.dataset.kind=type || "native";
    const attr=comp || obj;
    const children=[];
    // Xiumi applies pose to its outer component and style to an inner pin. Their transforms coexist.
    let content=el;
    if(comp && !Array.isArray(obj.tds)){
      content=create("section");el.append(content);
    }
    if(comp){
      const tpl=comp.tplId || "";
      if(!/^(?:paper-cp:(?:layout|image|header|body|separator|line|content|text|footer)\/)/.test(tpl) && tpl!=="paper-cp:2017-8-10/4" && !Array.isArray(obj.tds)){
        report.status=rank(report.status,"approximate");report.issues.push("组件外层 "+tpl);
      }
      for(const [key,val] of Object.entries(obj)){
        if(key==="_comp"||key==="$$hashKey")continue;
        if(Array.isArray(val))val.forEach((v,i)=>{if(v&&typeof v==="object")children.push([v,[...path,key,i]])});
        else if(val?.type || val?._comp)children.push([val,[...path,key]]);
      }
      if(!children.length){report.status="unsupported";report.issues.push("未识别的原生容器");}
    }else if(["group","container","table"].includes(type)){
      if(type==="table"){report.status=rank(report.status,"approximate");report.issues.push("组合表格由原生行布局近似");}
      (obj.items||[]).forEach((v,i)=>children.push([v,[...path,"items",i]]));
    }else if(type==="text"){
      const t=create("template");t.innerHTML=obj.text||"";
      for(const n of t.content.querySelectorAll("*")){
        if(!["P","DIV","SECTION","SPAN","B","STRONG","EM","I","U","S","STRIKE","DEL","A","BR","SUB","SUP","OL","UL","LI"].includes(n.tagName)){
          report.status=rank(report.status,"approximate");report.issues.push("富文本 "+n.tagName);
          if(["SCRIPT","IFRAME","OBJECT","STYLE","LINK","FORM"].includes(n.tagName)){n.remove();continue;}
        }
        for(const a of [...n.attributes]) if(/^on/i.test(a.name)||/^(srcdoc|src|action)$/i.test(a.name))n.removeAttribute(a.name);
        if(n.tagName==="A")n.addEventListener("click",e=>e.preventDefault());
      }
      el.append(t.content);
    }else if(type==="image"){
      const src=["src","url","uri","imageUrl","imageURL"].map(k=>obj[k]).find(x=>typeof x==="string"&&x);
      if(src)el.src=src.startsWith("//")?"https:"+src:src;
      el.alt="";
    }else if(type==="classic-table"){
      el.style.borderCollapse="collapse";el.style.tableLayout="fixed";
      const cols=create("colgroup");el.append(cols);
      for(const column of obj.thead || []){const c=create("col");apply(c,column.style,report);cols.append(c);}
      (obj.items||[]).forEach((v,i)=>children.push([v,[...path,"items",i]]));
    }else if(type==="shape"){
      report.status=rank(report.status,"approximate");report.issues.push("形状按原生尺寸观察");
    }else{
      report.status="unsupported";report.issues.push("未适配 "+(type||"结构"));
      for(const [k,v] of Object.entries(obj)){
        if(k==="style"||k==="constraint")continue;
        if(Array.isArray(v))v.forEach((c,i)=>{if(c&&(c._comp||c.type))children.push([c,[...path,k,i]])});
        else if(v?.type || v?._comp)children.push([v,[...path,k]]);
      }
    }
    for(const [k,v] of Object.entries(attr.constraint||{})){
      if(v!=null&&!knownConstraints.has(k)){report.status=rank(report.status,"approximate");report.issues.push("constraint."+k);}
    }
    if(attr.anim || obj.svgAnim){report.status=rank(report.status,"approximate");report.issues.push("动画需实站观察");}
    if(comp&&comp.pose){
      const geom={};
      for(const k of ["position","width","height","left","right","top","bottom","transform","transformOrigin","margin","marginTop","marginBottom","marginLeft","marginRight","zIndex"])if(comp.pose[k]!=null)geom[k]=comp.pose[k];
      apply(el,geom,report);
    }
    apply(content,attr.style,report);
    if(type==="image" && /^\d+(?:\.\d+)?px$/.test(attr.style?.width||"") && !attr.style?.maxWidth)el.style.maxWidth="none";
    if(comp?.tplId==="paper-cp:2017-8-10/4" && obj.txt1){
      // Captured hanging-label family. All three palette values come from its native auxiliary cells.
      const aux=comp.aux||{}, badge=create("div"),pins=create("div"), border=create("div");
      badge.style.display="inline-block";pins.style.cssText="text-align:center;margin-bottom:-10px;position:relative";
      for(let i=0;i<2;i++){
        if(i){const gap=create("i");gap.style.cssText="display:inline-block;width:20%";pins.append(gap);}
        const pin=create("i"),stick=create("i"),dot=create("i");
        pin.style.cssText="display:inline-block;vertical-align:bottom;width:6px";
        stick.style.cssText="display:block;width:2px;height:16px;margin:auto";
        dot.style.cssText="display:block;width:6px;height:6px;border-radius:50%";
        stick.style.backgroundColor=dot.style.backgroundColor=aux.bgc2?.value||"currentColor";pin.append(stick,dot);pins.append(pin);
      }
      border.style.borderRight=border.style.borderBottom="5px solid "+(aux.bdc2?.value||"transparent");
      border.style.backgroundColor=aux.bgc3?.value||"transparent";
      badge.append(pins,border);content.append(badge);content=border;
    }
    if(comp?.$$tnEditingAttr?.hidden)el.style.display="none";
    if(report.status==="unsupported" && parentStatus!=="unsupported"){
      const note=create("small");note.className="missing";note.textContent="待秀米核对 · "+(type||"原生结构");el.append(note);
    }
    if(comp&&Array.isArray(obj.tds)){
      for(const [i,td] of obj.tds.entries()){
        const tdPath=[...path,"tds",i], cell=create("td");
        cell.colSpan=td.colSpan||1;cell.rowSpan=td.rowSpan||1;
        const observed=render(td,tdPath,report.status);
        apply(cell,td.style,report);cell.append(observed);el.append(cell);
      }
    }else for(const [v,p] of children)content.append(render(v,p,report.status));
    return el;
  }
  const pageReport={issues:[],status:"supported"};
  apply(root,data.pageStyle,pageReport);
  data.roots.forEach((obj,i)=>root.append(render(obj,[i],pageReport.status)));
  for(const node of data.nodes)if(!coverage[node.id])coverage[node.id]={id:node.id,path:node.path,status:"unsupported",issues:["结构未映射到画面"]};
  window.opslionReview={revision:data.revision,coverage,pageReport};
}

