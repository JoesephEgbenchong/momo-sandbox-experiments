require("dotenv").config();
const ngrok = require("@ngrok/ngrok");

async function main() {
  const forwarder = await ngrok.forward({
    //The port your local server is running on. This should match the port in your service.js file.
    addr: 8080,
    authtoken: process.env.NGROK_AUTHTOKEN,
    domain: process.env.NGROK_DOMAIN,
    //secure endpoint with a Traffic Policy
    //This could also be a path to a Traffic Policy file.
    traffic_policy: JSON.stringify({
      on_http_request: [
        { actions: [{ type: "oauth", config: { provider: "google" } }] },
      ],
    }),
  });

  // Log the public URL of the ngrok tunnel to the console
  console.log(`Available at: ${forwarder.url()}`);

  // An unresolved Promise alone doesn't hold the event loop open (no libuv
  // handle backs it), so the process would exit right after this. A real
  // handle like an interval is needed to keep the tunnel process running.
  setInterval(() => {}, 1 << 30);
}

main();
