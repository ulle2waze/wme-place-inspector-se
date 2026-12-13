#!/usr/bin/env python3
"""Gör om Google-arket "WPI – Standardservices per verksamhetstyp" till profiles/services-v2.json.

Användning:
    python3 tools/sync_profiles.py ARKET.xlsx [--out profiles/services-v2.json] [--script WME_Place_Inspector_SE.user.js]

Format 2 (WPI 0.18.12): kedjornas namnmönster gäller hela ord, och kedjans verksamhetstyper
(kolumnen Verksamhetstyp, flera kommaseparerade) avgör vilka WME-kategorier kedjan gäller för.
Äldre WPI-versioner läser profiles/services.json i format 1, som inte längre uppdateras.

Arket exporteras som .xlsx från Google Drive. Skriptet läser flikarna Verksamhetstyper och
Kedjor, kontrollerar värdena och skriver JSON-filen som WPI hämtar. Vid fel skrivs ingen fil.
"""
import argparse
import datetime as dt
import json
import re
import sys
from pathlib import Path

import openpyxl

# Samma ordning och id:n som wmeServices i skriptet. Rubrikerna i arket ska vara etiketterna.
SERVICES = [
    ('AIR_CONDITIONING', 'Luftkonditionering'),
    ('CREDIT_CARDS', 'Betalkort'),
    ('CURBSIDE_PICKUP', 'Upphämtning vid bil'),
    ('DELIVERIES', 'Leverans'),
    ('DRIVETHROUGH', 'Drive-through'),
    ('OUTSIDE_SEATING', 'Uteservering'),
    ('PARKING_FOR_CUSTOMERS', 'Kundparkering'),
    ('RESERVATIONS', 'Bokning'),
    ('RESTROOMS', 'Toalett'),
    ('TAKE_AWAY', 'Takeaway'),
    ('VALET_SERVICE', 'Parkeringsservice'),
    ('WHEELCHAIR_ACCESSIBLE', 'Rullstolsanpassat'),
    ('WI_FI', 'Wi-Fi'),
]
SERVICE_BY_LABEL = {label.lower(): sid for sid, label in SERVICES}
LEVELS = {'alltid': 'always', 'ofta': 'often'}


def text(value):
    return '' if value is None else str(value).strip()


def split_list(value):
    return [part.strip() for part in re.split(r'[,;\n]+', text(value)) if part.strip()]


def known_categories(script_path):
    """WME-kategorierna som WPI känner till, ur kategoritabellen i skriptet."""
    source = Path(script_path).read_text(encoding='utf-8')
    block = re.search(r'const mapped=\{(.*?)\n\s*\};', source, re.S)
    if not block:
        raise SystemExit('Hittar inte kategoritabellen (const mapped) i skriptet.')
    return set(re.findall(r'"([A-Z_]+)"\s*:', block.group(1)))


def header_row(sheet, first_label):
    for row in sheet.iter_rows(min_row=1, max_row=30):
        if text(row[0].value).lower() == first_label.lower():
            return row[0].row
    raise SystemExit(f'Fliken {sheet.title}: hittar ingen rubrikrad som börjar med "{first_label}".')


def read_table(sheet, first_label, fixed, errors):
    """Läser en tabell. fixed = rubriker före servicekolumnerna."""
    head = header_row(sheet, first_label)
    headers = [text(c.value) for c in sheet[head]]
    while headers and not headers[-1]:
        headers.pop()
    for i, name in enumerate(fixed):
        if i >= len(headers) or headers[i].lower() != name.lower():
            errors.append(f'{sheet.title}: kolumn {i + 1} ska heta "{name}", inte "{headers[i] if i < len(headers) else ""}".')
    service_cols = {}
    comment_col = None
    for i, name in enumerate(headers[len(fixed):], start=len(fixed)):
        if name.lower() == 'kommentar':
            comment_col = i
        elif name.lower() in SERVICE_BY_LABEL:
            service_cols[i] = SERVICE_BY_LABEL[name.lower()]
        elif name:
            errors.append(f'{sheet.title}: okänd kolumnrubrik "{name}".')
    missing = {label for sid, label in SERVICES} - {headers[i] for i in service_cols}
    for label in sorted(missing):
        errors.append(f'{sheet.title}: kolumnen "{label}" saknas.')

    rows = []
    for row in sheet.iter_rows(min_row=head + 1):
        cells = [c.value for c in row]
        if not any(text(v) for v in cells):
            continue
        rec = {'row': row[0].row, 'fixed': [text(cells[i]) if i < len(cells) else '' for i in range(len(fixed))],
               'always': [], 'often': [], 'comment': ''}
        for i, sid in service_cols.items():
            raw = text(cells[i]) if i < len(cells) else ''
            if not raw:
                continue
            level = LEVELS.get(raw.lower())
            if not level:
                col = openpyxl.utils.get_column_letter(i + 1)
                errors.append(f'{sheet.title}!{col}{row[0].row}: "{raw}" är inte Alltid eller Ofta.')
                continue
            rec[level].append(sid)
        if comment_col is not None and comment_col < len(cells):
            rec['comment'] = text(cells[comment_col])
        rows.append(rec)
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('xlsx')
    ap.add_argument('--out', default='profiles/services-v2.json')
    ap.add_argument('--script', default='WME_Place_Inspector_SE.user.js')
    ap.add_argument('--synced', help='Tidpunkt för synken (ISO), standard nu')
    args = ap.parse_args()

    categories = known_categories(args.script)
    book = openpyxl.load_workbook(args.xlsx, data_only=True)
    errors, warnings = [], []

    types = []
    names = set()
    for rec in read_table(book['Verksamhetstyper'], 'Verksamhetstyp',
                          ['Verksamhetstyp', 'WME-kategorier', 'Namnmönster'], errors):
        name, cats, pats = rec['fixed']
        if not name:
            errors.append(f'Verksamhetstyper rad {rec["row"]}: Verksamhetstyp saknas.')
            continue
        cat_list = [c.upper() for c in split_list(cats)]
        for c in cat_list:
            if c not in categories:
                errors.append(f'Verksamhetstyper rad {rec["row"]} ({name}): okänd WME-kategori "{c}".')
        pat_list = [p.lower() for p in split_list(pats)]
        if not cat_list and not pat_list:
            warnings.append(f'Verksamhetstyper rad {rec["row"]} ({name}): varken kategori eller namnmönster, raden används inte.')
            continue
        names.add(name.lower())
        types.append({'name': name, 'categories': cat_list, 'patterns': pat_list,
                      'always': rec['always'], 'often': rec['often'], 'comment': rec['comment']})

    chains = []
    for rec in read_table(book['Kedjor'], 'Kedja', ['Kedja', 'Namnmönster', 'Verksamhetstyp'], errors):
        name, pats, type_name = rec['fixed']
        if not name:
            errors.append(f'Kedjor rad {rec["row"]}: Kedja saknas.')
            continue
        pat_list = [p.lower() for p in split_list(pats)] or [name.lower()]
        type_names = split_list(type_name)
        for t in type_names:
            if t.lower() not in names:
                warnings.append(f'Kedjor rad {rec["row"]} ({name}): verksamhetstypen "{t}" finns inte i Verksamhetstyper och används inte.')
        chains.append({'name': name, 'patterns': pat_list, 'type': type_name,
                       'typeNames': [t for t in type_names if t.lower() in names],
                       'always': rec['always'], 'often': rec['often'], 'comment': rec['comment']})

    # Samma namnmönster i flera kedjor betyder oftast en kopierad rad: bara den första används.
    seen = {}
    for chain in chains:
        for pat in chain['patterns']:
            if pat in seen:
                warnings.append(f'Kedjor: {chain["name"]} har samma namnmönster "{pat}" som {seen[pat]}. Bara {seen[pat]} används för det mönstret.')
            else:
                seen[pat] = chain['name']

    for w in warnings:
        print('Varning:', w)
    if errors:
        for e in errors:
            print('Fel:', e)
        print(f'{len(errors)} fel. Ingen fil skrevs.')
        sys.exit(1)

    synced = args.synced or dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()
    data = {'format': 2, 'synced': synced,
            'source': 'Google-arket WPI – Standardservices per verksamhetstyp',
            'types': types, 'chains': chains}
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(data, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    print(f'Skrev {out}: {len(types)} verksamhetstyper, {len(chains)} kedjor, synkad {synced}.')


if __name__ == '__main__':
    main()
