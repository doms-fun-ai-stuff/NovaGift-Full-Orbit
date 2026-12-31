#!/usr/bin/env python3
"""Reads a built contract program and compares what it really exports with the expected interface.

usage: check-built.py <program.wasm> <interface.rs from 'stellar contract info interface'> <expected-interface.txt>
Exit 0 only when (a) the functions the wasm file exports and (b) the functions its contract
description lists are both exactly the expected names, and (c) the signatures match.
"""
import hashlib, re, sys

wasm_path, interface_path, expected_path = sys.argv[1:4]
data = open(wasm_path, 'rb').read()
assert data[:4] == b'\0asm', 'not a wasm file'

def leb(pos):
    value = shift = 0
    while True:
        byte = data[pos]; pos += 1
        value |= (byte & 0x7f) << shift; shift += 7
        if byte < 0x80: return value, pos

pos, exports, imports, custom = 8, [], 0, []
while pos < len(data):
    section = data[pos]; size, pos = leb(pos + 1); end = pos + size
    if section == 7:  # exports
        count, p = leb(pos)
        for _ in range(count):
            n, p = leb(p); name = data[p:p + n].decode(); p += n
            kind = data[p]; _, p = leb(p + 1)
            exports.append((('function', 'table', 'memory', 'global')[kind], name))
    elif section == 2:
        imports, _ = leb(pos)
    elif section == 0:
        n, p = leb(pos); custom.append((data[p:p + n].decode(), end - p - n))
    pos = end

expected = [line.strip() for line in open(expected_path) if line.strip()]
expected_names = sorted(line.split('(')[0] for line in expected)
exported_functions = sorted(name for kind, name in exports if kind == 'function')
others = sorted(f'{kind} {name}' for kind, name in exports if kind != 'function')

text = re.sub(r'\s+', ' ', open(interface_path).read())
described = []
for name, args, ret in re.findall(r'\bfn (\w+) ?\(([^)]*)\) ?(?:-> ?([^;{]+?))? ?[;{]', text):
    args = [a.strip() for a in args.split(',') if a.strip()]
    args = [a for a in args if not re.match(r'^_?env ?:', a)]
    line = f"{name}({', '.join(args)})" + (f' -> {ret.strip()}' if ret else '')
    described.append(re.sub(r'\bsoroban_sdk::', '', line))
described.sort()
described_names = [line.split('(')[0] for line in described]

print(f'program: {len(data)} bytes, sha256 {hashlib.sha256(data).hexdigest()}')
print(f'host functions imported: {imports}; custom sections: ' + ', '.join(f'{n} ({s} bytes)' for n, s in custom))
print(f'exports that are not functions: {", ".join(others) or "none"}')
print(f'functions exported by the wasm file ({len(exported_functions)}): {" ".join(exported_functions)}')
ok = True
def check(label, got, want):
    global ok
    if got == want:
        print(f'{label}: exactly as expected ({len(want)})')
    else:
        ok = False
        print(f'{label}: DIFFERENT')
        for item in sorted(set(got) - set(want)): print(f'  not expected: {item}')
        for item in sorted(set(want) - set(got)): print(f'  missing:      {item}')
check('function exports of the wasm file', exported_functions, expected_names)
check('functions in the contract description', described_names, expected_names)
check('signatures in the contract description', described, sorted(expected))
for word in ('raw_mint', 'burn', 'upgrade', 'transfer_ownership', 'accept_ownership', 'renounce_ownership', 'set_metadata', 'sequential_mint'):
    if any(word in name for name in exported_functions + described_names):
        ok = False; print(f'FOUND a function that must not exist: {word}')
print('RESULT: ' + ('interface exactly as expected' if ok else 'INTERFACE DIFFERS'))
sys.exit(0 if ok else 1)
