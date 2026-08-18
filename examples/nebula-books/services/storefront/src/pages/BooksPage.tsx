import React, { useEffect, useState } from 'react';
import { listBooks } from '../api/client.js';
export function BooksPage() {
  const [books, setBooks] = useState<any[]>([]);
  useEffect(() => { listBooks().then(setBooks); }, []);
  return <ul>{books.map((b) => <li key={b.id}>{b.title}</li>)}</ul>;
}
