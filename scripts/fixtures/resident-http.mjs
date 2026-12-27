import { once } from "node:events";
import { createServer } from "node:http";
import { Readable } from "node:stream";

// Some fixtures replace process.env to isolate credentials. Select the
// transport once on import, before entering those disposable environments.
const memory=process.env.DECK_TEST_TRANSPORT==="memory";

export async function fixtureServer(t,handler) {
  if (!memory) {
    const server=createServer(handler);
    t.after(()=>{server.closeAllConnections();server.close();});
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    return "http://127.0.0.1:"+server.address().port;
  }

  // Keep the same HTTP handlers and payload assertions. This opt-in path
  // exercises protocol behavior, not real TCP binding or socket delivery.
  t.diagnostic("DECK_TEST_TRANSPORT=memory · simulated HTTP without TCP");
  const origin="http://127.0.0.1:43291";
  t.mock.method(globalThis,"fetch",async (input,init)=>{
    const request=new Request(input,init);
    const url=new URL(request.url);
    if (url.origin!==origin || request.method!=="POST") throw Error("Unexpected fixture request.");
    request.signal.throwIfAborted();
    const body=Buffer.from(await request.arrayBuffer());
    const headers=Object.fromEntries(request.headers);
    headers.host=url.host;
    headers["content-length"]=String(body.length);
    const destroy=()=>{throw new TypeError("Simulated connection dropped");};
    const req=Object.assign(Readable.from([body]),{
      url:url.pathname+url.search,headers,method:request.method,socket:{destroy},
    });
    let response;
    const res={
      status:200,
      writeHead(status,headers) { this.status=status; this.headers=headers; return this; },
      end(data) { response=new Response(data,{status:this.status,headers:this.headers}); },
      destroy,
    };
    await handler(req,res);
    request.signal.throwIfAborted();
    if (!response) throw Error("Fixture did not end its response.");
    return response;
  });
  return origin;
}
