const http = require("http");

const server = http.createServer((req, res) => {
  console.log(`${req.method} ${req.url}`);
  res.writeHead(200, { "Content-Type": "text/html" });
  //res.end("<html><body><h1>Hello from Node.js HTTP Server!</h1></body></html>");
  const html = `
  <!DOCTYPE html>
  <html>
    <head>
      <title>Hello from Node.js HTTP Server!</title>
    </head>
    <body>
      <h1>Hello from Node.js HTTP Server! this is a simple HTML page.</h1>
    </body>
  </html>`;
  res.end(html);
});

server.listen(8080, () => {
  console.log("Server listening on port 8080");
});
