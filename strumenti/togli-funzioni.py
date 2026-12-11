#!/usr/bin/env python3
"""Toglie da un file .gs/.js le funzioni di primo livello indicate, con il commento /** */ subito sopra.
Una funzione finisce sulla sua stessa riga se le graffe si chiudono lì, altrimenti alla prima riga "}".
Uso: togli-funzioni.py file nome1 nome2 ...   Stampa le funzioni non trovate."""
import re, sys

def togli(righe, nome):
    pat = re.compile(r'^(?:export )?(?:async )?function ' + re.escape(nome) + r'\(')
    for i, r in enumerate(righe):
        if not pat.match(r):
            continue
        fine = i
        if r.count('{') == 0 or r.count('{') != r.count('}'):
            fine = next(j for j in range(i + 1, len(righe)) if righe[j].rstrip('\n') == '}')
        inizio = i
        if i > 0 and righe[i - 1].rstrip().endswith('*/'):
            k = i - 1
            while not righe[k].lstrip().startswith('/*'):
                k -= 1
            inizio = k
        if fine + 1 < len(righe) and righe[fine + 1].strip() == '' and (inizio == 0 or righe[inizio - 1].strip() == ''):
            fine += 1  # niente doppie righe vuote
        return righe[:inizio] + righe[fine + 1:], True
    return righe, False

p, nomi = sys.argv[1], sys.argv[2:]
righe = open(p).readlines()
for n in nomi:
    righe, trovata = togli(righe, n)
    if not trovata:
        print('non trovata:', n)
open(p, 'w').write(''.join(righe))
