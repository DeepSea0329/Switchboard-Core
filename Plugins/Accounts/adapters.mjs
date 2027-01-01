import {workbuddy} from './workbuddy.mjs';
import {ensure,transport} from './transport.mjs';
import {qoder,minimax} from './device.mjs';
import {raccoon,loomy} from './sessions.mjs';
import {trae} from './trae.mjs';
import {known} from './ui/catalog.mjs';

export function adapters(send=globalThis.fetch,clock=Date.now) {
  const call=transport(send);
  const wb=workbuddy(send,clock), q=qoder(call,clock);
  const providers={cn:wb,global:wb,qodercn:q,qodercom:q,minimax:minimax(call,clock),
    raccoon:raccoon(call,clock),loomy:loomy(call,clock),traework:trae(call,clock)};
  function use(region,method) {
    ensure(known(region) && typeof providers[region]?.[method]==='function','input');
    return providers[region][method];
  }
  const api={
    start: region=>use(region,'start')(region),
    poll: (region,state)=>use(region,'poll')(region,state),
    authorize: (region,value)=>use(region,'authorize')(value)
  };
  for(const name of ['balance','renew','activity','claim']) {
    api[name]=(s,...args)=>use(s.region,name)(s,...args);
  }
  return api;
}
