package handlers

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/nebula-books/inventory-service/internal/stock"
)

func Reserve(c *gin.Context) {
	res, err := stock.Reserve(c.Request.Context(), c.PostForm("bookId"), 1)
	if err != nil {
		c.JSON(http.StatusConflict, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, res)
}

func GetStock(c *gin.Context) {
	level, _ := stock.Level(c.Request.Context(), c.Param("bookId"))
	c.JSON(http.StatusOK, level)
}
