// Fetch does not report upload progress. This adapter runs only for a
// same-origin file part. The client adds the usual session context and
// checks the response, including an expired or switched workspace.
export function partTransport(progress: (bytes: number) => void): typeof fetch {
  return (input, init) =>
    new Promise<Response>((resolve, reject) => {
      if (
        typeof input !== "string" ||
        !/^\/api\/drive\/uploads\/[^/?#]+\/parts\/\d+$/.test(input) ||
        init?.method !== "POST" ||
        !(init.body instanceof Blob)
      ) {
        reject(new Error("Invalid upload part"));
        return;
      }
      const xhr = new XMLHttpRequest();
      xhr.open("POST", input);
      new Headers(init.headers).forEach((value, key) => xhr.setRequestHeader(key, value));
      const fail = () => reject(new Error("Interrupted upload"));
      xhr.onerror = fail;
      xhr.onabort = fail;
      xhr.ontimeout = fail;
      xhr.upload.onprogress = (e) => progress(e.loaded);
      xhr.onload = () => {
        if (xhr.status < 200 || xhr.status > 599) return fail();
        const headers = new Headers();
        for (const name of ["content-type", "x-files-context"]) {
          const value = xhr.getResponseHeader(name);
          if (value) headers.set(name, value);
        }
        resolve(new Response([204, 205, 304].includes(xhr.status) ? null : xhr.responseText, { status: xhr.status, headers }));
      };
      xhr.send(init.body);
    });
}
