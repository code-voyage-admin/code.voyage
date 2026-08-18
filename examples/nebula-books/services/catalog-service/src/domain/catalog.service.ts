import axios from 'axios';
import Redis from 'ioredis';
import { BookRepository } from '../persistence/book.repository.js';
export interface Book { id: string; isbn: string; title: string; authorId: string; price: number; currency: string; }
const redis = new Redis(process.env.REDIS_URL);
export class CatalogService {
  private repo = new BookRepository();
  async addBook(input: { isbn: string; title: string; authorId: string; price: number; currency: string }): Promise<Book> {
    const { data } = await axios.get(`https://api.isbndb.example/v1/books/${input.isbn}`);
    const book: Book = { id: `book_${input.isbn}`, ...input, title: input.title || data.title };
    await this.repo.save(book);
    return book;
  }
  async getBook(id: string) {
    const cached = await redis.get(`book:${id}`);
    if (cached) return JSON.parse(cached);
    const book = await this.repo.findById(id);
    await redis.set(`book:${id}`, JSON.stringify(book), 'EX', 300);
    return book;
  }
  async listBooks() { return this.repo.list(); }
}
