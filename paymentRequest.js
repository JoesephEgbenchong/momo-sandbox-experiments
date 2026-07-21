require("dotenv").config();

async function main() {
  const response = await fetch("https://api.notchpay.co/payments", {
    method: "POST",
    headers: {
      Authorization: process.env.NOTCHPAY_PUBLIC_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: 5000,
      currency: "XAF",
      customer: {
        name: "John Doe",
        email: "john@example.com",
        phone: "+237670393007",
      },
      description: "Payment for Order #123567845",
      callback: "https://your-website.com/callback",
      reference: "order_123",
    }),
  });

  const data = await response.json();

  if (!response.ok) {
    console.error("NotchPay error:", data);
    return;
  }

  console.log("Authorization URL:", data.authorization_url);
}

main().catch((error) => console.error("Error:", error));
