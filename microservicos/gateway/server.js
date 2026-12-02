const express = require("express");
const axios = require("axios");

const app = express();

app.use(express.json());
app.use((erro, req, res, next) => {
    if (erro.type === "entity.parse.failed") return res.status(400).json({ erro: "JSON inválido" });
    next(erro);
});

const PRODUTOS_URL =
    process.env.PRODUTOS_URL || "http://localhost:3001";

const PEDIDOS_URL =
    process.env.PEDIDOS_URL || "http://localhost:3002";

const ENTREGAS_URL =
    process.env.ENTREGAS_URL || "http://localhost:3003";


app.use("/produtos", async (req, res) => {
    try {
        const resposta = await axios({
            method: req.method,
            url: `${PRODUTOS_URL}${req.originalUrl}`,
            data: req.body,
            timeout: 3000
        });

        res.status(resposta.status).json(resposta.data);
    } catch (erro) {
        if (erro.response) {
            return res.status(erro.response.status).json(erro.response.data);
        }

        return res.status(503).json({
            erro: "Serviço de Produtos indisponível"
        });
    }
});

app.use("/pedidos", async (req, res) => {
    try {
        const resposta = await axios({
            method: req.method,
            url: `${PEDIDOS_URL}${req.originalUrl}`,
            data: req.body,
            timeout: 5000
        });

        res.status(resposta.status).json(resposta.data);
    } catch (erro) {
        if (erro.response) {
            return res.status(erro.response.status).json(erro.response.data);
        }

        return res.status(503).json({
            erro: "Serviço de Pedidos indisponível"
        });
    }
});


app.use("/entregas", async (req, res) => {
    try {
        const resposta = await axios({
            method: req.method,
            url: `${ENTREGAS_URL}${req.originalUrl}`,
            data: req.body,
            timeout: 5000
        });

        res.status(resposta.status).json(resposta.data);
    } catch (erro) {
        if (erro.response) {
            return res.status(erro.response.status).json(erro.response.data);
        }
        return res.status(503).json({ erro: "Serviço de Entregas indisponível" });
    }
});

if (require.main === module) {
    const port = process.env.PORT || 3000;
    app.listen(port, () => {
        console.log(`Gateway rodando na porta ${port}`);
    });
}

module.exports = app;
