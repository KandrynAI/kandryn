module example.com/svc

go 1.22

toolchain go1.22.4

require (
	github.com/gin-gonic/gin v1.9.1
	golang.org/x/net v0.23.0 // indirect
	github.com/old/thing v1.0.0
	github.com/local/fork v0.3.0
	example.com/pseudo v0.0.0-20240101000000-abcdef123456 // indirect
)

require github.com/stretchr/testify v1.9.0

replace github.com/old/thing => github.com/new/thing v1.2.0

replace github.com/local/fork => ../fork

exclude github.com/bad/one v1.0.0
