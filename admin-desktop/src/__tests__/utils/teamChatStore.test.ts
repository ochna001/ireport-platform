// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { TeamChatStore } from '../../main/teamChatStore';
const { DatabaseSync } = require('node:sqlite');
const request={actorId:'actor-a',incidentId:'incident-a',clientMessageId:'key-a',body:'Need support'};
const delivered={id:'server-a',incident_id:'incident-a',sender_id:'actor-a',sender_name:'Dispatcher',sender_role:'Desk Officer',station_name:'Station',was_lead:false,body:request.body,created_at:'2026-11-08T04:00:00Z',client_message_id:'key-a'};
describe('team conversation durability',()=>{
 it('keeps an offline message across reload and delivers with the same key',async()=>{
  const db=new DatabaseSync(':memory:');const store=new TeamChatStore(db);store.queue(request);
  await store.flush('actor-a',vi.fn().mockRejectedValue(new Error('Network unavailable')));
  const reloaded=new TeamChatStore(db);expect(reloaded.list('actor-a','incident-a')[0].delivery_state).toBe('queued_locally');
  const send=vi.fn().mockResolvedValue([delivered]);await reloaded.flush('actor-a',send);
  expect(send).toHaveBeenCalledWith(request);expect(reloaded.list('actor-a','incident-a')).toEqual([delivered]);db.close();
 });
 it('isolates history and queued messages across accounts and incidents',()=>{
  const db=new DatabaseSync(':memory:');const store=new TeamChatStore(db);store.queue(request);store.cache('actor-a','incident-a',[delivered]);
  expect(store.list('actor-b','incident-a')).toEqual([]);expect(store.list('actor-a','incident-b')).toEqual([]);db.close();
 });
 it('stops retries for denied membership and preserves text without changing message identity',async()=>{
  const db=new DatabaseSync(':memory:');const store=new TeamChatStore(db);store.queue(request);
  const send=vi.fn().mockRejectedValue(new Error('This incident is not assigned to your team'));
  await store.flush('actor-a',send);await store.flush('actor-a',send);expect(send).toHaveBeenCalledTimes(1);
  expect(store.list('actor-a','incident-a')[0].delivery_state).toBe('failed');expect(store.failure(request)).toContain('not assigned');
  expect(()=>store.queue({...request,body:'Changed text'})).toThrow();db.close();
 });
 it('keeps the original account message queued if the session switches during delivery',async()=>{
  const db=new DatabaseSync(':memory:');const store=new TeamChatStore(db);store.queue(request);
  await store.flush('actor-a',vi.fn().mockRejectedValue(new Error('Sign in to use team chat.')));
  expect(store.list('actor-a','incident-a')[0].delivery_state).toBe('queued_locally');
  expect(store.list('actor-b','incident-a')).toEqual([]);db.close();
 });

});
