package stock

import (
	"context"
	"os"

	"github.com/jackc/pgx/v5"
	"github.com/segmentio/kafka-go"
)

type Reservation struct {
	Ok            bool
	ReservationID string
}

func conn(ctx context.Context) (*pgx.Conn, error) {
	return pgx.Connect(ctx, os.Getenv("DATABASE_URL"))
}

func Reserve(ctx context.Context, bookID string, qty int) (*Reservation, error) {
	c, err := conn(ctx)
	if err != nil {
		return nil, err
	}
	_, err = c.Exec(ctx, "UPDATE stock_levels SET available = available - $2 WHERE book_id = $1", bookID, qty)
	return &Reservation{Ok: err == nil, ReservationID: "rsv_1"}, err
}

func Level(ctx context.Context, bookID string) (any, error) {
	c, _ := conn(ctx)
	row := c.QueryRow(ctx, "SELECT available FROM stock_levels WHERE book_id = $1", bookID)
	return row, nil
}

func ConsumeOrders() {
	r := kafka.NewReader(kafka.ReaderConfig{Brokers: []string{os.Getenv("KAFKA_BROKERS")}, Topic: "order.placed", GroupID: "inventory"})
	for {
		m, err := r.ReadMessage(context.Background())
		if err != nil {
			return
		}
		_ = m
	}
}
