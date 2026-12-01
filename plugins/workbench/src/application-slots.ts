const viewKinds = [
  {
    "id": "yomni.app-shell.workspace-view",
    "version": 1,
    "mode": "ui",
    "contextSchema": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string"
        },
        "sessionId": {
          "type": "string"
        },
        "locale": {
          "type": "string"
        },
        "accountKey": {
          "type": "string"
        }
      }
    },
    "contentSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "icon": {
          "type": "string"
        },
        "order": {
          "type": "number"
        },
        "component": {
          "type": "object",
          "properties": {
            "module": {
              "type": "string"
            },
            "export": {
              "type": "string"
            }
          },
          "required": [
            "module",
            "export"
          ]
        },
        "props": {
          "type": "object",
          "additionalProperties": true
        }
      },
      "required": [
        "component",
        "props"
      ]
    }
  },
  {
    "id": "yomni.app-shell.account-gate-view",
    "version": 1,
    "mode": "ui",
    "contextSchema": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string"
        },
        "sessionId": {
          "type": "string"
        },
        "locale": {
          "type": "string"
        },
        "accountKey": {
          "type": "string"
        }
      }
    },
    "contentSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "icon": {
          "type": "string"
        },
        "order": {
          "type": "number"
        },
        "component": {
          "type": "object",
          "properties": {
            "module": {
              "type": "string"
            },
            "export": {
              "type": "string"
            }
          },
          "required": [
            "module",
            "export"
          ]
        },
        "props": {
          "type": "object",
          "additionalProperties": true
        }
      },
      "required": [
        "component",
        "props"
      ]
    }
  },
  {
    "id": "yomni.app-shell.sidebar-footer-view",
    "version": 1,
    "mode": "ui",
    "contextSchema": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string"
        },
        "sessionId": {
          "type": "string"
        },
        "locale": {
          "type": "string"
        },
        "accountKey": {
          "type": "string"
        }
      }
    },
    "contentSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "icon": {
          "type": "string"
        },
        "order": {
          "type": "number"
        },
        "component": {
          "type": "object",
          "properties": {
            "module": {
              "type": "string"
            },
            "export": {
              "type": "string"
            }
          },
          "required": [
            "module",
            "export"
          ]
        },
        "props": {
          "type": "object",
          "additionalProperties": true
        },
        "grow": {
          "type": "number",
          "minimum": 0
        }
      },
      "required": [
        "component",
        "props"
      ]
    }
  },
  {
    "id": "yomni.app-shell.settings-view",
    "version": 1,
    "mode": "ui",
    "contextSchema": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string"
        },
        "sessionId": {
          "type": "string"
        },
        "locale": {
          "type": "string"
        },
        "accountKey": {
          "type": "string"
        }
      }
    },
    "contentSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "icon": {
          "type": "string"
        },
        "order": {
          "type": "number"
        },
        "component": {
          "type": "object",
          "properties": {
            "module": {
              "type": "string"
            },
            "export": {
              "type": "string"
            }
          },
          "required": [
            "module",
            "export"
          ]
        },
        "props": {
          "type": "object",
          "additionalProperties": true
        }
      },
      "required": [
        "component",
        "props"
      ]
    }
  },
  {
    "id": "yomni.app-shell.plugin-manager-view",
    "version": 1,
    "mode": "ui",
    "contextSchema": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string"
        },
        "sessionId": {
          "type": "string"
        },
        "locale": {
          "type": "string"
        },
        "accountKey": {
          "type": "string"
        }
      }
    },
    "contentSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "icon": {
          "type": "string"
        },
        "order": {
          "type": "number"
        },
        "component": {
          "type": "object",
          "properties": {
            "module": {
              "type": "string"
            },
            "export": {
              "type": "string"
            }
          },
          "required": [
            "module",
            "export"
          ]
        },
        "props": {
          "type": "object",
          "additionalProperties": true
        }
      },
      "required": [
        "component",
        "props"
      ]
    }
  },
  {
    "id": "yomni.app-shell.effects-view",
    "version": 1,
    "mode": "ui",
    "contextSchema": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string"
        },
        "sessionId": {
          "type": "string"
        },
        "locale": {
          "type": "string"
        },
        "accountKey": {
          "type": "string"
        }
      }
    },
    "contentSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "icon": {
          "type": "string"
        },
        "order": {
          "type": "number"
        },
        "component": {
          "type": "object",
          "properties": {
            "module": {
              "type": "string"
            },
            "export": {
              "type": "string"
            }
          },
          "required": [
            "module",
            "export"
          ]
        },
        "props": {
          "type": "object",
          "additionalProperties": true
        }
      },
      "required": [
        "component",
        "props"
      ]
    }
  },
  {
    "id": "yomni.app-shell.notification-presenter-view",
    "version": 1,
    "mode": "ui",
    "contextSchema": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string"
        },
        "sessionId": {
          "type": "string"
        },
        "locale": {
          "type": "string"
        },
        "accountKey": {
          "type": "string"
        }
      }
    },
    "contentSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "icon": {
          "type": "string"
        },
        "order": {
          "type": "number"
        },
        "component": {
          "type": "object",
          "properties": {
            "module": {
              "type": "string"
            },
            "export": {
              "type": "string"
            }
          },
          "required": [
            "module",
            "export"
          ]
        },
        "props": {
          "type": "object",
          "additionalProperties": true
        }
      },
      "required": [
        "component",
        "props"
      ]
    }
  },
  {
    "id": "yomni.app-shell.public-interactions-view",
    "version": 1,
    "mode": "ui",
    "contextSchema": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string"
        },
        "sessionId": {
          "type": "string"
        },
        "locale": {
          "type": "string"
        },
        "accountKey": {
          "type": "string"
        }
      }
    },
    "contentSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "icon": {
          "type": "string"
        },
        "order": {
          "type": "number"
        },
        "component": {
          "type": "object",
          "properties": {
            "module": {
              "type": "string"
            },
            "export": {
              "type": "string"
            }
          },
          "required": [
            "module",
            "export"
          ]
        },
        "props": {
          "type": "object",
          "additionalProperties": true
        }
      },
      "required": [
        "component",
        "props"
      ]
    }
  },
  {
    "id": "yomni.app-shell.notification-entry-view",
    "version": 1,
    "mode": "ui",
    "contextSchema": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string"
        },
        "sessionId": {
          "type": "string"
        },
        "locale": {
          "type": "string"
        },
        "accountKey": {
          "type": "string"
        }
      }
    },
    "contentSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "icon": {
          "type": "string"
        },
        "order": {
          "type": "number"
        },
        "component": {
          "type": "object",
          "properties": {
            "module": {
              "type": "string"
            },
            "export": {
              "type": "string"
            }
          },
          "required": [
            "module",
            "export"
          ]
        },
        "props": {
          "type": "object",
          "additionalProperties": true
        }
      },
      "required": [
        "component",
        "props"
      ]
    }
  },
  {
    "id": "yomni.app-shell.connectors-view",
    "version": 1,
    "mode": "ui",
    "contextSchema": {
      "type": "object",
      "properties": {
        "projectId": {
          "type": "string"
        },
        "sessionId": {
          "type": "string"
        },
        "locale": {
          "type": "string"
        },
        "accountKey": {
          "type": "string"
        }
      }
    },
    "contentSchema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "icon": {
          "type": "string"
        },
        "order": {
          "type": "number"
        },
        "component": {
          "type": "object",
          "properties": {
            "module": {
              "type": "string"
            },
            "export": {
              "type": "string"
            }
          },
          "required": [
            "module",
            "export"
          ]
        },
        "props": {
          "type": "object",
          "additionalProperties": true
        }
      },
      "required": [
        "component",
        "props"
      ]
    }
  }
] as const;
const statusBarKind = {
  ...viewKinds[0],
  id: "yomni.app-shell.status-bar-item",
  contentSchema: {
    ...viewKinds[0].contentSchema,
    properties: {
      ...viewKinds[0].contentSchema.properties,
      locales: { type: "object" },
      defaultPlacement: { enum: ["hidden"] },
    },
  },
} as const;
export const applicationKinds = [...viewKinds, statusBarKind] as const;
export const applicationSlots = [
  ...["start", "end"].map((side) => ({
    id: `yomni.app-shell.status-bar.${side}`,
    version: 1,
    kind: { id: statusBarKind.id, version: 1 },
  }) as const),
  {
    "id": "yomni.app-shell.workspace",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.workspace-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-shell.account-gate",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.account-gate-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-shell.settings",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.settings-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-shell.plugin-manager",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.plugin-manager-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-shell.effects",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.effects-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-shell.notification-presenter",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.notification-presenter-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-shell.public-interactions",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.public-interactions-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-shell.notification-entry",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.notification-entry-view",
      "version": 1
    }
  },
  {
    "id": "yomni.app-shell.connectors",
    "version": 1,
    "kind": {
      "id": "yomni.app-shell.connectors-view",
      "version": 1
    }
  }
] as const;
