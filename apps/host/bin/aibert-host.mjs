#!/usr/bin/env node
import 'tsx';
import '../src/loaders/register-raw.mjs';

await import('../src/main.ts');
