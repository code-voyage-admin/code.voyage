const BASE = import.meta.env.VITE_API_URL;
export async function listBooks() { return (await fetch(`${BASE}/api/books`)).json(); }
export async function placeOrder(body: unknown) { return (await fetch(`${BASE}/api/orders`, { method: 'POST', body: JSON.stringify(body) })).json(); }
export async function addReview(body: unknown) { return (await fetch(`${BASE}/api/reviews`, { method: 'POST', body: JSON.stringify(body) })).json(); }
