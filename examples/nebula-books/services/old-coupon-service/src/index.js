// Legacy coupon processing. Not wired to anything anymore.
function applyCoupon(order) {
  return { ...order, discount: 5 };
}
function main() {
  console.log(applyCoupon({ id: 1 }));
}
main();
