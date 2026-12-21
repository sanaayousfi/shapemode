---
title: Why not code mode?
description: How shapemode differs from code mode and programmatic tool calling.
---

Code mode and programmatic tool calling have the model write code against typed tool signatures. That works well when the API declares what it returns.

Most tools don't. MCP servers and internal APIs often return undocumented JSON. shapemode reads the schema from the result that came back, so it works on tools you don't control.

It also leaves your agent as it is: normal tool calling, plus one tool.
