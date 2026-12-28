export function workerRequest(request: Request, exchange: (body: unknown) => unknown): Promise<Response>;
export function macRequest(request: Request, exchange: (body: unknown, token: string) => unknown): Promise<Response>;
