"""Build the joint tutoring regression article from its Word occurrences and real native parts."""

import base64


def build(doc, library, project):
    blocks = {b["id"]: b for b in doc.source["blocks"]}

    def source(n):
        return f"B{n:05}"

    def take(key, n=1):
        return library.instantiate(doc, key, n)

    def children(group):
        return [group.at(["items", i]) for i in range(len(group.native_copy()["items"]))]

    def body(n, role="body", owner=None, *, change=None, reason=None):
        comp = take("C06", 13)
        cell = comp.find(kind="text").one()
        doc.text(cell, source=source(n), change=change, reason=reason, role=role, owner=owner)
        doc.style(cell, "paragraph", **{"text-align": "left", "text-indent": "0", "margin": "0"})
        doc.style(cell, "style", fontSize="100%", lineHeight="1.85", color="#423b32")
        doc.style(
            comp,
            "comp.style",
            marginTop="0px",
            marginBottom="8px",
            marginLeft="0",
            marginRight="0",
            paddingLeft="0",
            paddingRight="0",
        )
        if role in ("heading", "label"):
            doc.style(cell, "style", fontWeight="bold", color="#965f28")
        return comp, cell

    doc.page_style = library.page_style("C04")
    doc.article.update(
        title="活动丨" + blocks[source(1)]["text"], summary="八院系计概辅导将于12月13日举行，三类报名同步开放"
    )
    doc.constraints["allowSvg"] = False
    doc.exclusions[source(1)] = {"field": "title", "reason": "Word 首段用作图文标题"}
    # These Word tables each hold a single QR image; their source occurrence and crop remain bound.
    for issue in doc.source.get("issues", []):
        if issue["kind"] == "table":
            doc.resolutions[issue["id"]] = "该表是单幅二维码的载体，按 Word 图位和裁切使用原图"
    for n, owner in (
        (20, "lecturer"),
        (21, "lecturer"),
        (29, "volunteer"),
        (30, "volunteer"),
        (31, "student"),
        (32, "student"),
        (33, "student"),
        (34, "student"),
    ):
        blocks[source(n)]["owner"] = owner

    def title(n):
        item = take("C04-1")
        cell = item.find(kind="text").one()
        wording = blocks[source(n)]["text"]
        doc.text(
            cell,
            source=source(n),
            role="heading",
            change=wording.rstrip("：") if wording.endswith("：") else None,
            reason="栏目标题独立成行，名单紧随其后",
        )
        doc.style(cell, "style", fontWeight="bold")
        doc.append(item)

    def panel(which, ns):
        panel = take("C04", which)
        slot = panel.at(["col1", "items", 0, "col1"])
        doc.set_children(slot, [body(n)[0] for n in ns])
        doc.append(panel)
        return panel

    panel(5, [2, 3, 4])
    title(5)
    schedule = take("C04-4")
    heading = schedule.find(kind="text", text_contains="奖品介绍").one()
    doc.text(heading, source=source(6), change="活动时间", reason="独立标题下已有日期和时段", role="heading")
    doc.style(heading, "style", fontWeight="bold")
    area = schedule.at(["col1", "items", 1, "col1"])
    doc.set_children(area, [body(n)[0] for n in range(7, 14)])
    doc.append(schedule)

    def recruitment(numbers):
        title(numbers[0])
        group = take("C04", 5)
        prose = group.at(["col1", "items", 0, "col1"])
        doc.set_children(
            prose, [body(n, "label" if n in (numbers[1], numbers[3]) else "body")[0] for n in numbers[1:]]
        )
        # Use the source panel's text surround, dropping its decorative character for longer prose.
        with doc.edit_native(group, reason="职责与待遇沿用正文围边，移除与开场重复的角色装饰") as tx:
            tx.native()["col1"]["items"] = tx.native()["col1"]["items"][:1]
        doc.append(group)

    def signup_shell():
        card = take("C04-5")
        area = card.at(["col1", "items", 1, "col1", "items", 0, "col1"])
        qr = next(r for r in children(area) if r.find(kind="image"))
        return card, area, qr, card.find(kind="text", text_contains="活动报名").one()

    def qr_for(proto, n, owner):
        comp = doc.clone(proto)
        cell = comp.find(kind="image").one()
        doc.image(cell, source(n), owner=owner)
        doc.style(cell, "style", width="145px", maxWidth="100%", height="auto")
        doc.style(comp, "comp.style", textAlign="center", marginTop="6px", marginBottom="10px")
        return comp, cell

    recruitment([14, 15, 16, 17, 18, 19])
    lecturer, slot, proto, label = signup_shell()
    doc.text(
        label,
        source=source(20),
        change="讲师报名",
        reason="将扫描提示改为入口标签，对象来自讲师招募章节",
        role="heading",
        owner="lecturer",
    )
    doc.style(label, "style", fontWeight="bold")
    image, cell = qr_for(proto, 21, "lecturer")
    doc.set_children(slot, [image])
    doc.relate(cell, label, "action_for")
    doc.append(lecturer)
    recruitment([22, 23, 24, 25, 26, 27, 28])
    joint, slot, proto, heading = signup_shell()
    doc.text(heading, runs=[{"text": "报名入口", "bold": True}], role="editorial-label")
    doc.changes.append(
        {
            "operation": "label",
            "node": heading.id,
            "after": "报名入口",
            "reason": "并列呈现答疑志愿者和被辅导同学两个对象",
        }
    )
    volunteer, vlabel = body(
        29, "label", "volunteer", change="答疑志愿者报名", reason="从所属招募章节取对象名称作为二维码标题"
    )
    volunteer_qr, vc = qr_for(proto, 30, "volunteer")
    student, slabel = body(31, "label", "student")
    doc.style(student, "comp.style", marginTop="15px", paddingTop="12px", borderTop="1px solid #e8d8bb")
    invitation, _ = body(
        32,
        owner="student",
        change=blocks[source(32)]["text"].rstrip("：") + "。",
        reason="说明独立成句，后接学生二维码",
    )
    student_qr, sc = qr_for(proto, 33, "student")
    note, nc = body(34, owner="student")
    doc.style(nc, "style", fontSize="94%", lineHeight="1.8")
    doc.set_children(slot, [volunteer, volunteer_qr, student, invitation, student_qr, note])
    doc.relate(vc, vlabel, "action_for")
    doc.relate(sc, slabel, "action_for")
    doc.relate(nc, sc, "qualifies")
    doc.append(joint)
    closing = panel(10, [35, 36])
    closing_group = closing.at(["col1", "items", 0, "col1"])
    doc.style(closing_group, "style", paddingLeft="12px", paddingRight="12px")
    for cell in closing_group.find(kind="text"):
        doc.style(cell, "paragraph", **{"text-align": "center", "text-wrap": "pretty"})
    # Preserve the exact Word characters; the last punctuation stays with the preceding word.
    final_sentence = closing_group.find(kind="text", text_contains="hello world").one()
    with doc.edit_native(final_sentence, reason="让末尾语气符号与提分二字同处一行") as tx:
        cell = tx.native()
        cell["text"] = cell["text"].replace("提分～", "<span style='white-space:nowrap'>提分～</span>")
    end = take("C04-6")
    doc.text(end.find(kind="text").one(), source=source(37), role="label")
    doc.append(end)
    title(38)
    for n in range(39, 50):
        comp, cell = body(n)
        doc.style(comp, "comp.style", marginBottom="2px")
        doc.append(comp)
    footer = take("C04", 13)
    doc.tag(footer.find(kind="image").one(), role="brand")
    doc.append(footer)

    # Frozen local copies of the four official visual assets accompany this example.
    media = project.root / "official-images"
    refs = {
        "f235b0f1": "cdab064061.png",
        "3f6fd1c5": "cd4b8f643b.png",
        "75a0fd47": "c3cf20be6f.jpg",
        "/tpl-paper/image/": "1bdf2ef354.png",
    }
    for cell in doc.find(kind="image"):
        native = cell.native_copy()
        if native["src"].startswith("data:"):
            continue
        name = next((v for k, v in refs.items() if k in native["src"]), None)
        if name and (media / name).is_file():
            mime = "jpeg" if name.endswith(".jpg") else "png"
            with doc.edit_native(cell, reason="将栏目原图内嵌，保留可编辑原生图片") as tx:
                tx.native()["src"] = (
                    "data:image/" + mime + ";base64," + base64.b64encode((media / name).read_bytes()).decode()
                )
