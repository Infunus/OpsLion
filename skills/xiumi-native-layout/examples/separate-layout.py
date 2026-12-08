"""A short service notice: two different time windows, each beside its own conditions."""


def build(doc, library, project):
    doc.page_style = library.page_style("C06")
    doc.page_style.update(
        backgroundColor="#ffffff", backgroundImage="none", paddingLeft="20px", paddingRight="20px"
    )
    doc.article["title"] = "自习室预约与候补通知"
    for first, owner in ((1, "reservation"), (4, "waitlist")):
        for offset in range(3):
            sid = f"B{first + offset:05}"
            block = next(b for b in doc.source["blocks"] if b["id"] == sid)
            block["owner"] = owner
            comp = library.instantiate(doc, "C06", 13)
            cell = comp.find(kind="text").one()
            doc.text(cell, source=sid, role="heading" if offset == 0 else "body", owner=owner)
            doc.style(cell, "paragraph", **{"text-align": "left", "text-indent": "0"})
            doc.style(comp, "comp.style", marginTop="20px" if offset == 0 else "2px", marginBottom="4px")
            if offset == 0:
                doc.style(cell, "style", fontWeight="bold", borderBottom="1px solid #b8c5ba", color="#335642")
                title = cell
            else:
                doc.relate(cell, title, "belongs_to")
            doc.append(comp)
