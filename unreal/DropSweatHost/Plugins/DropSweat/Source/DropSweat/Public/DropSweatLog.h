#pragma once

#include "Logging/LogMacros.h"
#include "Stats/Stats.h"

DROPSWEAT_API DECLARE_LOG_CATEGORY_EXTERN(LogDropSweat, Log, All);

// « stat DropSweat » en jeu ; les mêmes portées apparaissent comme minuteurs CPU dans Unreal Insights
DECLARE_STATS_GROUP(TEXT("DropSweat"), STATGROUP_DropSweat, STATCAT_Advanced);
