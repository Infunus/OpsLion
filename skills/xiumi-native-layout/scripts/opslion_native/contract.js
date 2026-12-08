/* Canonical browser contract. sync_runtime.py embeds this function in the MAIN-world adapter. */
function nativeContract() {
  const limits = { modules: 500, sequence: 1000, slots: 15000, depth: 60, nodes: 100000 };
  const images = ["src", "url", "uri", "imageUrl", "imageURL"];
  function textRuns(markup) {
    const holder = document.createElement("template");
    holder.innerHTML = markup;
    const root = holder.content;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const out = [];
    while (walker.nextNode()) out.push(walker.currentNode);
    return { holder, root, out };
  }
  function materialize(markup, edits) {
    const { holder, root, out } = textRuns(markup);
    for (const { slot, value } of edits) {
      if (slot.empty && slot.run === 0 && slot.original === "" && !out.length) {
        const target = root.querySelector("p,span,section,div") || root;
        target.querySelector("br")?.remove();
        target.append(document.createTextNode(value));
      } else {
        const node = out[slot.run];
        if (!node || node.nodeValue !== slot.original) throw Error("文字片段与指定 run 原值不符 " + slot.id);
        const fragment = document.createDocumentFragment();
        value.replace(/\r\n?/g, "\n").split("\n").forEach((part, index) => {
          if (index) fragment.append(document.createElement("br"));
          fragment.append(document.createTextNode(part));
        });
        node.replaceWith(fragment);
      }
    }
    return holder.innerHTML;
  }
  function rekey(roots, generate) {
    const globalIds = new Map();
    const localIds = roots.map(() => new Map());
    function record(map, old, next) {
      map.set(old, map.has(old) ? null : next);
    }
    function visit(obj, fn) {
      if (!obj || typeof obj !== "object") return;
      fn(obj);
      for (const [key, child] of Object.entries(obj)) if (key !== "$$hashKey") visit(child, fn);
    }
    roots.forEach((root, index) => visit(root, obj => {
      if (typeof obj._$uuid !== "string") return;
      const old = obj._$uuid, next = generate(old);
      record(globalIds, old, next);
      record(localIds[index], old, next);
      obj._$uuid = next;
    }));
    roots.forEach((root, index) => {
      function target(old) {
        const map = localIds[index].has(old) ? localIds[index] : globalIds;
        if (!map.get(old)) throw Error("原生引用缺失或有歧义 " + old + "（实例 " + (index + 1) + "）");
        return map.get(old);
      }
      const turn = /^(xiumish:\/\/turn\.opera\/cubes\/[\w.-]+\/pages\/uuid\/)([\w.-]+)/i;
      const action = /^xiumish:\/\/action\.opera\/cubes\/[\w.-]+\/animation\/play$/i;
      function link(item) {
        if (typeof item === "string") return item.replace(turn, (_, prefix, id) => prefix + target(id));
        if (item && typeof item.href === "string") {
          if (action.test(item.href) && item.targets) {
            item.targets = Object.fromEntries(Object.entries(item.targets).map(([id, value]) => [target(id), value]));
          }
          item.href = link(item.href);
        }
        return item;
      }
      visit(root, obj => {
        if (typeof obj.refCompId === "string" && obj.refCompId) obj.refCompId = target(obj.refCompId);
        if (obj.link) obj.link = Array.isArray(obj.link) ? obj.link.map(link) : link(obj.link);
      });
    });
    return roots;
  }
  return { limits, images, textRuns, materialize, rekey };
}
