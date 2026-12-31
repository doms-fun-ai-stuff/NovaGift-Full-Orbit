import {execFileSync} from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { ports, env, check } from './fixture.mjs';

export function guardListeners() {
  const rows = execFileSync('ss', ['-H', '-ltn'],{encoding:'utf8'}).trim().split('\n').map(line=>line.split(/\s+/)[3]);
  for (const [name, port] of Object.entries(ports)) {
    const sockets = rows.filter(x=>x.endsWith(':'+port));
    check(sockets.length===1 && sockets[0]==='127.0.0.1:'+port, 'loopback '+name);
  }
  const original=execFileSync('git',['show','f3f93139fc9822562cb50ca786d801a700d58ca5:prisma/schema.prisma'],{encoding:'utf8'});
  check(readFileSync('prisma/schema.prisma','utf8').startsWith(original.trimEnd()),'unmodified legacy schema');
  check(!execFileSync('git',['remote'],{encoding:'utf8'}).trim(),'no remote');
  console.log('PASS · all 7 listeners are private, existing schema intact, no remote');
}
export const db = new PrismaClient({datasourceUrl:env.DATABASE_URL,log:[]});

// Compare the actual pre-existing rows in memory. Never log a row, user address, env value or hash.
export async function snapshot() {
  const hash=createHash('sha256');
  for (const model of ['project','qrEvent','qrCode','eventDeposit','claimPass','recipient','outbox','userSkin']) {
    const rows=await db[model].findMany({orderBy:{id:'asc'}});
    hash.update(model).update(JSON.stringify(rows,(_key,v)=>typeof v==='bigint'?v.toString():v));
  }
  const awarded=await db.user.findMany({where:{credits:{not:0}},select:{id:true,credits:true},orderBy:{id:'asc'}});
  return hash.update(JSON.stringify(awarded)).digest('hex');
}
export async function noLegacyChanges(fn) {
  guardListeners();
  const before=await snapshot();
  try{
    await fn();
    check(before===await snapshot(),'zero changes to legacy projects, financial records, payouts or awards');
    console.log('PASS · no changes to legacy project, gift, deposit, payout, credit or award rows');
  }finally{await db.$disconnect();}
}


// Pass only the ID and authenticated organizer belonging to this fixture.
// Release active grants even when an assertion fails or the event was closed.
export async function releaseEvent(eventId, update) {
  const devices = await db.ticketDevice.findMany({where:{eventId,revokedAt:null},select:{id:true}});
  const results = await Promise.allSettled(devices.map(d => update('devices/'+d.id+'/revoke')));
  const event = await db.ticketEvent.findUniqueOrThrow({where:{id:eventId},select:{status:true}});
  if (event.status === 'OPEN') await update('close');
  check(results.every(r => r.status === 'fulfilled') &&
    await db.ticketDevice.count({where:{eventId,revokedAt:null}}) === 0, 'release only run-owned staff grants');
}
