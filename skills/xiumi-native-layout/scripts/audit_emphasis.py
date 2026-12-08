#!/usr/bin/env python3
"""Review bold/emphasis transfer from a Word file to a native Xiumi v4 packet.

This is an editorial candidate audit. It cannot verify the real editor's rendering
or infer arbitrary semantic title groups. Title groups are supplied by the AI,
never by the user, after it has identified heading roles in the workplan.
"""
import argparse, html, json, re, sys
from html.parser import HTMLParser
from pathlib import Path
from docx import Document
from docx.table import _Cell


def weight(style):
    if not isinstance(style,dict):return False
    v=style.get('fontWeight',style.get('font-weight',''))
    return str(v).lower() in ('bold','bolder') or (str(v).isdecimal() and int(v)>=600)


def word_runs(doc):
    yield from doc.paragraphs
    for table in doc.tables:
        for row in table.rows:
            # Actual XML cells only: merged table cells can appear multiple times
            # in python-docx row.cells, but must be audited once.
            for tc in row._tr.tc_lst:
                yield from _Cell(tc,table).paragraphs


def source_emphasis(path):
    doc=Document(path);spans=[]
    for paragraph in word_runs(doc):
        current=''
        for run in paragraph.runs:
            bold=run.bold
            if bold is None:
                try:bold=run.style.font.bold
                except Exception:bold=None
            if bold is None:
                try:bold=paragraph.style.font.bold
                except Exception:bold=None
            if bold and run.text:current+=run.text
            elif current:
                if current.strip():spans.append(current.strip())
                current=''
        if current.strip():spans.append(current.strip())
    return spans


class BoldHTML(HTMLParser):
    def __init__(self,edit_runs,full_bold=False):
        super().__init__(convert_charrefs=True)
        self.edits=edit_runs;self.default=bool(full_bold);self.flags=[]
        self.index=0;self.bold_segments=[];self.current='';self.all_text=''
    def _flush(self):
        if self.current.strip():self.bold_segments.append(self.current)
        self.current=''
    def handle_starttag(self,tag,attrs):
        # HTML void tags do not receive closing events, and must not remain
        # on the font-weight stack (else following text is falsely bold).
        if tag in ('br','hr','img','meta','input','wbr'):
            self._flush()
            return
        props=dict(attrs)
        style=props.get('style','')
        match=re.search(r'font-weight\s*:\s*(bold|bolder|normal|[1-9]00)\b',style,re.I)
        inherited=self.flags[-1] if self.flags else self.default
        flag=(tag in ('strong','b') or inherited)
        if match:flag=weight({'fontWeight':match.group(1)})
        self.flags.append(flag)
    def handle_startendtag(self,tag,attrs):
        if tag=='br':self._flush()
    def handle_endtag(self,tag):
        if tag in ('p','div','br'):self._flush()
        if self.flags:self.flags.pop()
    def handle_data(self,data):
        t=self.edits.get(self.index,data);self.index+=1;self.all_text+=t
        if (self.flags[-1] if self.flags else self.default):self.current+=t
        else:self._flush()
    def segments(self):
        self._flush();return self.bold_segments


def output_emphasis(packet, *, include_cells=False):
    blueprint=packet['nativeLayout']['blueprint'];slot_lookup={s['id']:s for s in blueprint['slots']}
    bold_segments=[];alltexts=[];cells=[]
    def traverse(obj,path):
        if isinstance(obj,dict):
            if obj.get('type')=='text' and isinstance(obj.get('text'),str):
                yield path,obj
            for k,v in obj.items():
                if k not in ('poster','_$raHTML','_viewport'):
                    yield from traverse(v,path+[k])
        elif isinstance(obj,list):
            for i,v in enumerate(obj):yield from traverse(v,path+[i])
    for seq_index,seq in enumerate(packet['nativeLayout']['sequence']):
        source=seq['source']
        edits={}
        for key,val in seq['edits'].items():
            slot=slot_lookup[key]
            if slot['kind']=='text':edits.setdefault(tuple(slot['path']),{})[slot['run']]=val
        for path,cell in traverse(blueprint['modules'][source],[source]):
            parsed=BoldHTML(edits.get(tuple(path),{}),weight(cell.get('style')))
            parsed.feed(cell['text'])
            spans=parsed.segments()
            bold_segments.extend(spans);alltexts.append(parsed.all_text)
            cells.append({'sequence_index':seq_index,'source':source,'path':path[1:],
                          'text':parsed.all_text,'bold_spans':spans})
    return (bold_segments,alltexts,cells) if include_cells else (bold_segments,alltexts)


def normalize(s):return re.sub(r'\s+','',html.unescape(s))


def density_warnings(cells, titles=(), source_spans=()):
    titles={normalize(t) for t in titles}
    source_spans={normalize(t) for t in source_spans}
    warnings=[]
    for cell in cells:
        content=normalize(cell['text']); total=len(content)
        count=sum(len(normalize(t)) for t in cell['bold_spans'])
        if total<25 or content in titles or content in source_spans or not count:continue
        ratio=min(count/total,1.0)
        if ratio>=.35:
            warnings.append({'sequence_index':cell['sequence_index'],'source':cell['source'],
                             'path':cell['path'],'preview':cell['text'][:80],
                             'bold_chars':count,'text_chars':total,'bold_ratio':round(ratio,3),
                             'reason':'full_or_near_full_bold' if ratio>=.9 else 'high_bold_density'})
    return warnings


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--source',required=False,help='Word .docx source')
    p.add_argument('--packet',required=False,help='Native .xiumi.json output')
    p.add_argument('--title-groups',help='JSON of AI-identified groups of same-role heading titles')
    p.add_argument('--out')
    p.add_argument('--project',help='审核当前冻结的原生工作区及来源绑定')
    args=p.parse_args()
    if args.project:
        from opslion_native.project import Project
        from opslion_native.model import at
        snap=Project(args.project).snapshot()
        report=snap.check()
        meta=snap.meta()
        from opslion_native.validation import chars
        roots=snap.native()['roots']
        report['emphasis']=[{'node':key,'path':n['path'],'role':n.get('role'),
                             'runs':[c for c,m in chars(at(roots,n['path']).get('text','')) if m.get('bold')]}
                            for key,n in meta['nodes'].items() if n.get('binding',{}).get('kind')=='text']
        report['boundNodes']=[{'node':key,'path':n['path'],'origin':n['origin'],'role':n.get('role'),
                               'source':n['binding']['source']} for key,n in meta['nodes'].items() if n.get('binding')]
        if args.out:Path(args.out).write_text(json.dumps(report,ensure_ascii=False,indent=2),'utf-8')
        print(json.dumps(report,ensure_ascii=False));return 0 if report['ok'] else 1
    if not args.source or not args.packet:p.error('请提供 --project 或 --source 和 --packet')

    spans=source_emphasis(args.source)
    blob,alltext,cells=output_emphasis(json.loads(Path(args.packet).read_text('utf-8')),include_cells=True)
    joined='|'.join(normalize(x) for x in blob)
    missing=[s for s in spans if normalize(s) and normalize(s) not in joined]
    group_reports=[];title_texts=[]
    if args.title_groups:
        groups=json.loads(Path(args.title_groups).read_text('utf-8'))['groups']
        for group in groups:
            name=group['name'];titles=group['titles'];title_texts.extend(titles)
            rows=[]
            for t in titles:
                hits=[c for c in cells if normalize(c['text'])==normalize(t)]
                states=set('bold' if sum(len(normalize(x)) for x in c['bold_spans'])==len(normalize(t)) else 'partial' if c['bold_spans'] else 'normal' for c in hits)
                state=next(iter(states)) if len(states)==1 else 'mixed' if states else 'missing'
                rows.append({'title':t,'present':bool(hits),'bold':state=='bold','weight':state})
            uniform=bool(rows) and len({r['weight'] for r in rows})==1 and rows[0]['weight'] in ('bold','normal')
            group_reports.append({'name':name,'members':rows,'consistent_bold':uniform})
    report={'ok':not missing and all(g['consistent_bold'] for g in group_reports),
            'source_bold_spans':len(spans),'missing_bold_spans':missing,
            'output_bold_segments':len(blob),'title_groups':group_reports,
            'density_warnings':density_warnings(cells,title_texts,spans),
            'warning':'This is a markup-based check; density warnings are advisory, not failures. Preserve source emphasis; manually inspect inherited formatting, title hierarchy, unnecessary added bold and real Xiumi rendering.'}
    if args.out:Path(args.out).write_text(json.dumps(report,ensure_ascii=False,indent=2),'utf-8')
    print(json.dumps(report,ensure_ascii=False,indent=2))
    return 0 if report['ok'] else 1

if __name__=='__main__':sys.exit(main())
