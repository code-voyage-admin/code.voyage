import axios from 'axios';
import { ReviewRepository } from '../persistence/review.repository.js';
export interface Review { id: string; bookId: string; customerId: string; rating: number; body: string; }
const catalog = axios.create({ baseURL: process.env.CATALOG_SERVICE_URL });
export class ReviewService {
  private repo = new ReviewRepository();
  async addReview(input: { bookId: string; customerId: string; rating: number; body: string }): Promise<Review> {
    await catalog.get(`/books/${input.bookId}`);
    const review: Review = { id: `rev_${Date.now()}`, ...input, rating: Math.min(5, Math.max(1, input.rating)) };
    await this.repo.save(review);
    return review;
  }
  async forBook(bookId: string) { return this.repo.forBook(bookId); }
}
