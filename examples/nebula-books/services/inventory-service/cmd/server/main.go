package main

import (
	"os"

	"github.com/gin-gonic/gin"
	"github.com/nebula-books/inventory-service/internal/handlers"
	"github.com/nebula-books/inventory-service/internal/stock"
)

func main() {
	go stock.ConsumeOrders()
	r := gin.Default()
	r.POST("/stock/reserve", handlers.Reserve)
	r.GET("/stock/:bookId", handlers.GetStock)
	r.Run(":" + os.Getenv("PORT"))
}
