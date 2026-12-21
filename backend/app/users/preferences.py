"""User preference vocabulary and defaults (shared by Module 1 and later modules)."""

from __future__ import annotations

from typing import Any

UI_LANGUAGES = ("en", "hi")  # system locales for UI text
# Product input languages the AI modules must understand. Hinglish is an INPUT style (Hindi in Latin
# script / code-mixed), not a separate UI locale.
INPUT_LANGUAGES = ("en", "hi", "hinglish")
DATE_FORMATS = ("DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD", "DD MMM YYYY")
NUMBER_FORMATS = ("indian", "international")  # 1,00,000.00 vs 100,000.00
THEMES = ("system", "light", "dark")
WEEK_STARTS = ("monday", "sunday")


def default_preferences(currency: str = "INR", timezone: str = "Asia/Kolkata") -> dict[str, Any]:
    return {
        "currency": currency,
        "ui_language": "en",
        "input_languages": ["en"],
        "timezone": timezone,
        "date_format": "DD/MM/YYYY",
        "number_format": "indian",
        "week_start": "monday",
        "theme": "system",
        "notifications": {
            # Security alerts (new sign-in, password change) cannot be switched off.
            "security_alerts_email": True,
            "product_updates_email": False,
            "weekly_summary_email": False,
            "push_reminders": False,
        },
        "privacy": {
            "analytics_opt_in": False,
            "ai_personalization_opt_in": False,
            "hide_amounts_on_home": False,
        },
    }
