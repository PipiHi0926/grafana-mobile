"""Start the server: python -m app   (PORT and HOST can be set in the environment)"""
import os

import uvicorn

uvicorn.run(
    "app.main:create_app", factory=True, host=os.environ.get("HOST", "0.0.0.0"),
    port=int(os.environ.get("PORT", "8080")), proxy_headers=True,
    workers=1,  # the query cache lives in memory, so exactly one process
)
