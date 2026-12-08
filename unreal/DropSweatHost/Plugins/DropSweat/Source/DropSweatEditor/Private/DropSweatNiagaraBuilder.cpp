#include "DropSweatNiagaraBuilder.h"

#include "AssetRegistry/AssetRegistryModule.h"
#include "EdGraphSchema_Niagara.h"
#include "Engine/StaticMesh.h"
#include "Materials/MaterialInterface.h"
#include "Misc/PackageName.h"
#include "NiagaraConstants.h"
#include "NiagaraDataInterfaceArrayFloat.h"
#include "NiagaraDataInterfaceArrayInt.h"
#include "NiagaraEditorUtilities.h"
#include "NiagaraEmitter.h"
#include "NiagaraEmitterFactoryNew.h"
#include "NiagaraEmitterHandle.h"
#include "NiagaraMeshRendererProperties.h"
#include "NiagaraNodeAssignment.h"
#include "NiagaraNodeFunctionCall.h"
#include "NiagaraNodeOutput.h"
#include "NiagaraParameterMapHistory.h"
#include "NiagaraScript.h"
#include "NiagaraSystem.h"
#include "NiagaraSystemFactoryNew.h"
#include "UObject/Package.h"
#include "ViewModels/Stack/NiagaraParameterHandle.h"
#include "ViewModels/Stack/NiagaraStackGraphUtilities.h"

using namespace DropSweatContent;

namespace
{
	const TCHAR* EmitterState = TEXT("/Niagara/Modules/Emitter/EmitterState.EmitterState");
	const TCHAR* SpawnPerFrame = TEXT("/Niagara/Modules/Emitter/SpawnPerFrame.SpawnPerFrame");
	const TCHAR* KillParticles = TEXT("/Niagara/Modules/Update/Lifetime/KillParticles.KillParticles");
	const TCHAR* ParticleState = TEXT("/Niagara/Modules/Update/Lifetime/ParticleState.ParticleState");
	const TCHAR* AddVelocityInCone = TEXT("/Niagara/Modules/Spawn/Velocity/AddVelocityInCone.AddVelocityInCone");
	const TCHAR* GravityForce = TEXT("/Niagara/Modules/Update/Forces/GravityForce.GravityForce");
	const TCHAR* SolveForces = TEXT("/Niagara/Modules/Solvers/SolveForcesAndVelocity.SolveForcesAndVelocity");
	const TCHAR* SelectPosition = TEXT("/Niagara/DynamicInputs/Arrays/SelectPositionFromArray.SelectPositionFromArray");
	const TCHAR* SelectQuat = TEXT("/Niagara/DynamicInputs/Arrays/SelectQuaternionFromArray.SelectQuaternionFromArray");
	const TCHAR* SelectVector = TEXT("/Niagara/DynamicInputs/Arrays/SelectVectorFromArray.SelectVectorFromArray");
	const TCHAR* SelectInt = TEXT("/Niagara/DynamicInputs/Arrays/SelectIntFromArray.SelectIntFromArray");
	const TCHAR* ExecIndex = TEXT("/Niagara/DynamicInputs/Execution/ReturnExecIndex.ReturnExecIndex");
	const TCHAR* MultiplyInt = TEXT("/Niagara/DynamicInputs/Multiply/Multiply_Int.Multiply_Int");
	const TCHAR* DivideInt = TEXT("/Niagara/DynamicInputs/Divide/Divide_Int.Divide_Int");
	const TCHAR* RangedFloat = TEXT("/Niagara/DynamicInputs/UniformRange/UniformRangedFloat.UniformRangedFloat");

	FNiagaraTypeDefinition ArrayOf(UClass* DataInterface) { return FNiagaraTypeDefinition(DataInterface); }

	/** Nom d'entrée sans l'espace « Module. ». */
	FString Short(FName Name)
	{
		FString S = Name.ToString();
		S.RemoveFromStart(TEXT("Module."));
		return S;
	}

	/** Un émetteur du système et l'édition de sa pile, comme dans l'éditeur (FNiagaraStackGraphUtilities). */
	struct FStack
	{
		UNiagaraSystem* System = nullptr;
		FVersionedNiagaraEmitter Emitter;
		FString EmitterName;
		UNiagaraNodeOutput* Output = nullptr;
		FReport* Report = nullptr;
		FString Where;

		void Error(const FString& Message) const { Report->Errors.Add(Where + TEXT(" : ") + Message); }

		UNiagaraNodeFunctionCall* Module(const TCHAR* Path) const
		{
			UNiagaraScript* Script = LoadObject<UNiagaraScript>(nullptr, Path);
			UNiagaraNodeFunctionCall* Call = Script ? FNiagaraStackGraphUtilities::AddScriptModuleToStack(Script, *Output) : nullptr;
			if (!Call) Error(FString::Printf(TEXT("module %s non ajouté"), Path));
			else if (DropSweatNiagaraContent::bListInputs) Report->Notes.Add(Where + TEXT(" : ") + Describe(*Call));
			return Call;
		}

		TArray<FNiagaraVariable> Inputs(const UNiagaraNodeFunctionCall& Call) const
		{
			TArray<FNiagaraVariable> Visible;
			TSet<FNiagaraVariable> Hidden;
			FNiagaraStackGraphUtilities::GetStackFunctionInputs(Call, Visible, Hidden, FCompileConstantResolver(Emitter, Output->GetUsage()),
				FNiagaraStackGraphUtilities::ENiagaraGetStackFunctionInputPinsOptions::AllInputs);
			for (const FNiagaraVariable& V : Hidden) Visible.AddUnique(V);
			return Visible;
		}

		FString Describe(const UNiagaraNodeFunctionCall& Call) const
		{
			TArray<FString> Names;
			for (const FNiagaraVariable& V : Inputs(Call)) Names.Add(FString::Printf(TEXT("« %s » (%s)"), *Short(V.GetName()), *V.GetType().GetName()));
			for (const UEdGraphPin* Pin : Call.Pins)
			{
				if (Pin->Direction == EGPD_Input && UEdGraphSchema_Niagara::PinToTypeDefinition(Pin).IsStatic())
				{
					Names.Add(FString::Printf(TEXT("aiguillage « %s » = %s"), *Pin->PinName.ToString(), *Pin->DefaultValue));
				}
			}
			return FString::Printf(TEXT("%s : %s"), *Call.GetFunctionName(), *FString::Join(Names, TEXT(", ")));
		}

		bool Find(const UNiagaraNodeFunctionCall& Call, const FString& Name, FNiagaraVariable& Out) const
		{
			for (const FNiagaraVariable& V : Inputs(Call))
			{
				if (Short(V.GetName()) == Name)
				{
					Out = V;
					return true;
				}
			}
			Error(FString::Printf(TEXT("entrée « %s » absente de %s"), *Name, *Describe(Call)));
			return false;
		}

		FNiagaraParameterHandle Aliased(const UNiagaraNodeFunctionCall& Call, const FNiagaraVariable& Input) const
		{
			return FNiagaraParameterHandle::CreateAliasedModuleParameterHandle(FNiagaraParameterHandle::CreateModuleParameterHandle(*Short(Input.GetName())), &Call);
		}

		UEdGraphPin* Override(UNiagaraNodeFunctionCall& Call, const FString& Name) const
		{
			FNiagaraVariable Input;
			if (!Find(Call, Name, Input)) return nullptr;
			return &FNiagaraStackGraphUtilities::GetOrCreateStackFunctionInputOverridePin(Call, Aliased(Call, Input), Input.GetType(), FGuid(), FGuid());
		}

		/** Entrée liée à un paramètre (User.*). */
		bool Link(UNiagaraNodeFunctionCall* Call, const FString& Name, const FNiagaraVariableBase& Parameter) const
		{
			UEdGraphPin* Pin = Call ? Override(*Call, Name) : nullptr;
			if (!Pin) return false;
			FNiagaraStackGraphUtilities::SetLinkedParameterValueForFunctionInput(*Pin, Parameter, { Parameter });
			return true;
		}

		/** Entrée donnée par une entrée dynamique ; renvoie son nœud. */
		UNiagaraNodeFunctionCall* Dynamic(UNiagaraNodeFunctionCall* Call, const FString& Name, const TCHAR* Path) const
		{
			UNiagaraScript* Script = LoadObject<UNiagaraScript>(nullptr, Path);
			if (!Script)
			{
				Error(FString::Printf(TEXT("entrée dynamique %s introuvable"), Path));
				return nullptr;
			}
			UEdGraphPin* Pin = Call ? Override(*Call, Name) : nullptr;
			if (!Pin) return nullptr;
			UNiagaraNodeFunctionCall* Node = nullptr;
			FNiagaraStackGraphUtilities::SetDynamicInputForFunctionInput(*Pin, Script, Node);
			if (!Node) Error(FString::Printf(TEXT("%s : entrée dynamique %s non posée"), *Name, Path));
			else if (DropSweatNiagaraContent::bListInputs) Report->Notes.Add(Where + TEXT(" : ") + Describe(*Node));
			return Node;
		}

		/**
		 * Valeur locale, écrite comme valeur par défaut de la broche de surcharge de l'entrée (chemin de l'éditeur quand
		 * les constantes d'itération rapide ne servent pas, UNiagaraStackFunctionInput::SetLocalValue) : la valeur est
		 * compilée comme littéral. Les constantes d'itération rapide ne sont pas utilisées : la préparation qui précède
		 * la compilation les recalcule et les a vidées pour l'émetteur des gouttes (journal du jalon 3.7).
		 */
		template <typename T>
		bool Constant(UNiagaraNodeFunctionCall* Call, const FString& Name, const T& Value) const
		{
			FNiagaraVariable Input;
			if (!Call || !Find(*Call, Name, Input)) return false;
			const FNiagaraTypeDefinition& Type = Input.GetType();
			if (Type.GetSize() != sizeof(T) || Type.IsDataInterface() || Type.IsUObject() || Type.IsStatic())
			{
				Error(FString::Printf(TEXT("%s : type %s inattendu"), *Name, *Input.GetType().GetName()));
				return false;
			}
			FNiagaraVariable Local(Type, NAME_None);
			Local.SetValue(Value);
			FString Default;
			if (!GetDefault<UEdGraphSchema_Niagara>()->TryGetPinDefaultValueFromNiagaraVariable(Local, Default))
			{
				Error(FString::Printf(TEXT("%s : valeur non convertible en texte (%s)"), *Name, *Type.GetName()));
				return false;
			}
			UEdGraphPin& Pin = FNiagaraStackGraphUtilities::GetOrCreateStackFunctionInputOverridePin(*Call, Aliased(*Call, Input), Type, FGuid(), FGuid());
			Pin.Modify();
			Pin.DefaultValue = Default;
			Cast<UNiagaraNode>(Pin.GetOwningNode())->MarkNodeRequiresSynchronization(TEXT("DropSweat : valeur locale"), true);
			if (DropSweatNiagaraContent::bListInputs) Report->Notes.Add(Where + FString::Printf(TEXT(" : %s.%s = %s"), *Call->GetFunctionName(), *Name, *Default));
			return true;
		}

		/** Aiguillage statique (énumération : nom affiché, booléen : true/false), porté par le nœud lui-même. */
		bool Switch(UNiagaraNodeFunctionCall* Call, const FString& Name, const FString& Value) const
		{
			if (!Call) return false;
			for (UEdGraphPin* Pin : Call->Pins)
			{
				if (Pin->Direction != EGPD_Input || Short(Pin->PinName) != Name) continue;
				const FNiagaraTypeDefinition Type = UEdGraphSchema_Niagara::PinToTypeDefinition(Pin);
				FString Default = Value;
				if (const UEnum* Enum = Type.GetEnum())
				{
					Default.Reset();
					for (int32 I = 0; I < Enum->NumEnums() - 1 && Default.IsEmpty(); ++I)
					{
						if (Enum->GetDisplayNameTextByIndex(I).ToString() == Value) Default = Enum->GetNameStringByIndex(I);
					}
					if (Default.IsEmpty())
					{
						Error(FString::Printf(TEXT("%s : valeur « %s » absente de %s"), *Name, *Value, *Enum->GetName()));
						return false;
					}
				}
				Pin->Modify();
				Pin->DefaultValue = Default;
				Call->MarkNodeRequiresSynchronization(TEXT("DropSweat : aiguillage statique"), true);
				return true;
			}
			Error(FString::Printf(TEXT("aiguillage « %s » absent de %s"), *Name, *Describe(*Call)));
			return false;
		}

		/**
		 * Entrée ← Select*FromArray(tableau)[Index] en mode « Direct Set » ; Index = indice d'exécution, divisé par
		 * PerElement quand plusieurs particules naissent par élément (division entière : particules k·P … k·P+P−1 → k).
		 */
		bool FromArray(UNiagaraNodeFunctionCall* Call, const FString& Name, const TCHAR* Select, const FString& ArrayInput, const FNiagaraVariableBase& Array,
			int32 PerElement = 1) const
		{
			UNiagaraNodeFunctionCall* Node = Dynamic(Call, Name, Select);
			if (!Node) return false;
			bool bOk = Switch(Node, TEXT("Array Sampling Mode"), TEXT("Direct Set"));
			bOk &= Link(Node, ArrayInput, Array);
			if (PerElement > 1)
			{
				UNiagaraNodeFunctionCall* Div = Dynamic(Node, TEXT("Direct Array Index"), DivideInt);
				bOk &= Div && Dynamic(Div, TEXT("A"), ExecIndex) != nullptr;
				bOk &= Div && Constant(Div, TEXT("B"), PerElement);
			}
			else
			{
				bOk &= Dynamic(Node, TEXT("Direct Array Index"), ExecIndex) != nullptr;
			}
			return bOk;
		}
	};

	/** Système neuf dans un paquet neuf (l'ancien objet, s'il est chargé, est écarté). */
	UNiagaraSystem* NewSystem(const FString& Path, FReport& Report)
	{
		if (!Path.StartsWith(FString(Root) + TEXT("/")))
		{
			Report.Errors.Add(FString::Printf(TEXT("%s hors de %s : refusé"), *Path, Root));
			return nullptr;
		}
		const FString Name = FPackageName::GetShortName(Path);
		UPackage* Package = CreatePackage(*Path);
		if (UObject* Old = FindObject<UObject>(Package, *Name))
		{
			Old->Rename(nullptr, GetTransientPackage(), REN_DontCreateRedirectors | REN_NonTransactional);
			Old->ClearFlags(RF_Public | RF_Standalone);
		}
		Package->MarkAsFullyLoaded();
		UNiagaraSystem* System = NewObject<UNiagaraSystem>(Package, *Name, RF_Public | RF_Standalone | RF_Transactional);
		UNiagaraSystemFactoryNew::InitializeSystem(System, true);
		FAssetRegistryModule::AssetCreated(System);
		return System;
	}

	/** Émetteur vide (CPU, repère du monde, sans interpolation à l'apparition) ajouté au système. */
	bool AddEmitter(UNiagaraSystem* System, const TCHAR* Name, FStack& EmitterUpdate, FStack& ParticleSpawn, FStack& ParticleUpdate, FReport& Report)
	{
		UNiagaraEmitter* Template = NewObject<UNiagaraEmitter>(GetTransientPackage(), MakeUniqueObjectName(GetTransientPackage(), UNiagaraEmitter::StaticClass(), Name), RF_Transactional);
		UNiagaraEmitterFactoryNew::InitializeEmitter(Template, false);
		const FGuid Id = FNiagaraEditorUtilities::AddEmitterToSystem(*System, *Template, Template->GetLatestEmitterData()->Version.VersionGuid, true);
		const FNiagaraEmitterHandle* Handle = System->GetEmitterHandles().FindByPredicate([&](const FNiagaraEmitterHandle& H) { return H.GetId() == Id; });
		FVersionedNiagaraEmitterData* Data = Handle ? Handle->GetEmitterData() : nullptr;
		if (!Data)
		{
			Report.Errors.Add(FString::Printf(TEXT("%s : émetteur %s non ajouté"), *System->GetName(), Name));
			return false;
		}
		Data->SimTarget = ENiagaraSimTarget::CPUSim;
		Data->bLocalSpace = false;
		Data->bDeterminism = false;
		// sans interpolation : le script de mise à jour ne tourne pas sur les particules de l'image où elles naissent
		Data->InterpolatedSpawnMode = ENiagaraInterpolatedSpawnMode::NoInterpolation;
		Data->SpawnScriptProps.Script->SetUsage(ENiagaraScriptUsage::ParticleSpawnScript);

		FStack Base;
		Base.System = System;
		Base.Emitter = Handle->GetInstance();
		Base.EmitterName = Base.Emitter.Emitter->GetUniqueEmitterName();
		Base.Report = &Report;
		auto Make = [&](UNiagaraScript* Script, const TCHAR* Stage)
		{
			FStack S = Base;
			S.Output = FNiagaraEditorUtilities::GetScriptOutputNode(*Script);
			S.Where = FString::Printf(TEXT("%s/%s (%s)"), *System->GetName(), *Base.EmitterName, Stage);
			return S;
		};
		EmitterUpdate = Make(Data->EmitterUpdateScriptProps.Script, TEXT("mise à jour de l'émetteur"));
		ParticleSpawn = Make(Data->SpawnScriptProps.Script, TEXT("apparition"));
		ParticleUpdate = Make(Data->UpdateScriptProps.Script, TEXT("mise à jour des particules"));
		if (!EmitterUpdate.Output || !ParticleSpawn.Output || !ParticleUpdate.Output)
		{
			Report.Errors.Add(FString::Printf(TEXT("%s : nœuds de sortie de l'émetteur absents"), *System->GetName()));
			return false;
		}
		return true;
	}

	UNiagaraMeshRendererProperties* AddMeshRenderer(const FStack& Stack, const TCHAR* Name, UStaticMesh* Mesh, UMaterialInterface* Material, int32 VisibilityTag)
	{
		UNiagaraEmitter* Emitter = Stack.Emitter.Emitter;
		UNiagaraMeshRendererProperties* R = NewObject<UNiagaraMeshRendererProperties>(Emitter, Name, RF_Transactional);
		if (R->Meshes.IsEmpty()) R->Meshes.AddDefaulted();
		R->Meshes[0].Mesh = Mesh;
		R->bOverrideMaterials = Material != nullptr;
		if (Material)
		{
			FNiagaraMeshMaterialOverride& Override = R->OverrideMaterials.AddDefaulted_GetRef();
			Override.ExplicitMat = Material;
		}
		R->bCastShadows = false;
		R->RendererVisibility = uint32(VisibilityTag);
		// fausse caustique du matériau des gouttes : direction de la lumière poussée par le pont
		FNiagaraMaterialAttributeBinding& Light = R->MaterialParameters.AttributeBindings.AddDefaulted_GetRef();
		Light.MaterialParameterName = TEXT("DropSweat_LightDir");
		Light.NiagaraVariable = FNiagaraVariableBase(FNiagaraTypeDefinition::GetVec3Def(), TEXT("User.LightDir"));
		Emitter->AddRenderer(R, Stack.Emitter.Version);
		return R;
	}

	void AddUser(UNiagaraSystem* System, const FNiagaraVariableBase& Parameter)
	{
		System->GetExposedParameters().AddParameter(FNiagaraVariable(Parameter), true, true);
	}

	/** Compilation (scripts VM) et relevé des messages. */
	bool Compile(UNiagaraSystem* System, FReport& Report)
	{
		System->RequestCompile(false);
		System->WaitForCompilationComplete(false, false);
		// la compilation passe par des tâches relevées au fil des images : relevé explicite, 120 s au plus
		const double Start = FPlatformTime::Seconds();
		while (System->HasOutstandingCompilationRequests() && FPlatformTime::Seconds() - Start < 120.0)
		{
			System->PollForCompilationComplete(true);
			FPlatformProcess::Sleep(0.02f);
		}
		TArray<UNiagaraScript*> Scripts = { System->GetSystemSpawnScript(), System->GetSystemUpdateScript() };
		int32 Valid = 0, Pending = 0;
		for (const FNiagaraEmitterHandle& H : System->GetEmitterHandles())
		{
			if (FVersionedNiagaraEmitterData* Data = H.GetEmitterData()) Data->GetScripts(Scripts, true);
		}
		for (const UNiagaraScript* S : Scripts)
		{
			Valid += S->GetVMExecutableData().IsValid() ? 1 : 0;
			Pending += S->IsScriptCompilationPending(false) ? 1 : 0;
		}
		int32 Errors = 0, Warnings = 0;
		if (DropSweatNiagaraContent::bListInputs)
		{
			for (const UNiagaraScript* S : Scripts)
			{
				TArray<FNiagaraVariable> Params;
				S->RapidIterationParameters.GetParameters(Params);
				TArray<FString> Names;
				for (const FNiagaraVariable& P : Params) Names.Add(P.GetName().ToString());
				Report.Notes.Add(FString::Printf(TEXT("%s, %s (%d) : %s"), *System->GetName(), *S->GetName(), int32(S->GetUsage()), *FString::Join(Names, TEXT(", "))));
			}
		}
		for (const UNiagaraScript* S : Scripts)
		{
			for (const FNiagaraCompileEvent& E : S->GetVMExecutableData().LastCompileEvents)
			{
				if (E.Severity == FNiagaraCompileEventSeverity::Error)
				{
					++Errors;
					Report.Errors.Add(FString::Printf(TEXT("%s, %s : %s"), *System->GetName(), *S->GetName(), *E.Message));
				}
				else if (E.Severity == FNiagaraCompileEventSeverity::Warning)
				{
					++Warnings;
					Report.Notes.Add(FString::Printf(TEXT("%s, %s : avertissement : %s"), *System->GetName(), *S->GetName(), *E.Message));
				}
			}
			if (S->GetLastCompileStatus() == ENiagaraScriptCompileStatus::NCS_Error && !Errors)
			{
				++Errors;
				Report.Errors.Add(FString::Printf(TEXT("%s, %s : compilation en échec"), *System->GetName(), *S->GetName()));
			}
		}
		// IsReadyToRun attend aussi le précalcul des PSO, qui n'avance pas en commandlet : critère des scripts VM
		Report.Notes.Add(FString::Printf(TEXT("%s compilé : %d/%d scripts VM valides, %d en attente, %d erreurs, %d avertissements"), *System->GetName(),
			Valid, Scripts.Num(), Pending, Errors, Warnings));
		if (Valid != Scripts.Num() || Pending) Report.Errors.Add(FString::Printf(TEXT("%s : compilation incomplète"), *System->GetName()));
		return Errors == 0 && Valid == Scripts.Num() && !Pending;
	}
}

UNiagaraSystem* DropSweatNiagaraContent::BuildDropsSystem(const FString& Path, const FDropMeshes& Meshes, FReport& Report)
{
	UNiagaraSystem* System = NewSystem(Path, Report);
	if (!System) return nullptr;
	const FNiagaraVariableBase DropCount(FNiagaraTypeDefinition::GetIntDef(), TEXT("User.DropCount"));
	const FNiagaraVariableBase DropPosition(ArrayOf(UNiagaraDataInterfaceArrayPosition::StaticClass()), TEXT("User.DropPosition"));
	const FNiagaraVariableBase DropRotation(ArrayOf(UNiagaraDataInterfaceArrayQuat::StaticClass()), TEXT("User.DropRotation"));
	const FNiagaraVariableBase DropScale(ArrayOf(UNiagaraDataInterfaceArrayFloat3::StaticClass()), TEXT("User.DropScale"));
	const FNiagaraVariableBase DropKind(ArrayOf(UNiagaraDataInterfaceArrayInt32::StaticClass()), TEXT("User.DropKind"));
	const FNiagaraVariableBase LightDir(FNiagaraTypeDefinition::GetVec3Def(), TEXT("User.LightDir"));
	for (const FNiagaraVariableBase& P : { DropCount, DropPosition, DropRotation, DropScale, DropKind, LightDir }) AddUser(System, P);

	FStack EmitterUpdate, Spawn, Update;
	if (!AddEmitter(System, TEXT("Drops"), EmitterUpdate, Spawn, Update, Report)) return nullptr;
	const int32 Before = Report.Errors.Num();

	// 1. émetteur : autant de particules que de gouttes, à chaque image
	EmitterUpdate.Module(EmitterState);
	EmitterUpdate.Link(EmitterUpdate.Module(SpawnPerFrame), TEXT("Spawn Count"), DropCount);

	// 2. apparition : pose de la goutte d'indice « indice d'exécution » dans les tableaux du pont
	const TArray<FNiagaraVariable> Targets = { SYS_PARAM_PARTICLES_POSITION, SYS_PARAM_PARTICLES_MESH_ORIENTATION, SYS_PARAM_PARTICLES_SCALE, SYS_PARAM_PARTICLES_VISIBILITY_TAG };
	TArray<FString> Defaults;
	for (const FNiagaraVariable& T : Targets) Defaults.Add(FNiagaraConstants::GetAttributeDefaultValue(T));
	UNiagaraNodeFunctionCall* Set = FNiagaraStackGraphUtilities::AddParameterModuleToStack(Targets, *Spawn.Output, INDEX_NONE, Defaults);
	if (!Set) Spawn.Error(TEXT("module Set Parameters non ajouté"));
	Spawn.FromArray(Set, TEXT("Particles.Position"), SelectPosition, TEXT("Position Array"), DropPosition);
	Spawn.FromArray(Set, TEXT("Particles.MeshOrientation"), SelectQuat, TEXT("Quaternion Selection Array"), DropRotation);
	Spawn.FromArray(Set, TEXT("Particles.Scale"), SelectVector, TEXT("Vector Selection Array"), DropScale);
	Spawn.FromArray(Set, TEXT("Particles.VisibilityTag"), SelectInt, TEXT("Int Selection Array"), DropKind);

	// 3. mise à jour : une particule ne vit qu'une image (la trame suivante la remplace)
	Update.Constant(Update.Module(KillParticles), TEXT("Kill Particles"), FNiagaraBool(true));

	// 4. rendu : calottes (étiquette 0) et gouttes en vol (étiquette 1)
	AddMeshRenderer(Spawn, TEXT("Caps"), Meshes.Cap, Meshes.CapMaterial, 0);
	AddMeshRenderer(Spawn, TEXT("Falling"), Meshes.Sphere, Meshes.SphereMaterial, 1);

	if (Report.Errors.Num() != Before || !Compile(System, Report)) return nullptr;
	Report.Assets.Add(System);
	return System;
}

UNiagaraSystem* DropSweatNiagaraContent::BuildSplashSystem(const FString& Path, const FDropMeshes& Meshes, FReport& Report)
{
	UNiagaraSystem* System = NewSystem(Path, Report);
	if (!System) return nullptr;
	const FNiagaraVariableBase ImpactCount(FNiagaraTypeDefinition::GetIntDef(), TEXT("User.ImpactCount"));
	const FNiagaraVariableBase ImpactPosition(ArrayOf(UNiagaraDataInterfaceArrayPosition::StaticClass()), TEXT("User.ImpactPosition"));
	const FNiagaraVariableBase ImpactDirection(ArrayOf(UNiagaraDataInterfaceArrayFloat3::StaticClass()), TEXT("User.ImpactDirection"));
	const FNiagaraVariableBase LightDir(FNiagaraTypeDefinition::GetVec3Def(), TEXT("User.LightDir"));
	for (const FNiagaraVariableBase& P : { ImpactCount, ImpactPosition, ImpactDirection, LightDir }) AddUser(System, P);

	FStack EmitterUpdate, Spawn, Update;
	if (!AddEmitter(System, TEXT("Splash"), EmitterUpdate, Spawn, Update, Report)) return nullptr;
	const int32 Before = Report.Errors.Num();

	// 1. émetteur : SplashPerImpact gouttelettes par impact de l'image
	EmitterUpdate.Module(EmitterState);
	UNiagaraNodeFunctionCall* Count = EmitterUpdate.Dynamic(EmitterUpdate.Module(SpawnPerFrame), TEXT("Spawn Count"), MultiplyInt);
	EmitterUpdate.Link(Count, TEXT("A"), ImpactCount);
	EmitterUpdate.Constant(Count, TEXT("B"), int32(DropSweatNiagaraContent::SplashPerImpact));

	// 2. apparition : impact d'indice « indice d'exécution / SplashPerImpact », durée de vie et taille tirées
	const TArray<FNiagaraVariable> Targets = { SYS_PARAM_PARTICLES_POSITION, SYS_PARAM_PARTICLES_LIFETIME, SYS_PARAM_PARTICLES_SCALE };
	TArray<FString> Defaults;
	for (const FNiagaraVariable& T : Targets) Defaults.Add(FNiagaraConstants::GetAttributeDefaultValue(T));
	UNiagaraNodeFunctionCall* Set = FNiagaraStackGraphUtilities::AddParameterModuleToStack(Targets, *Spawn.Output, INDEX_NONE, Defaults);
	if (!Set) Spawn.Error(TEXT("module Set Parameters non ajouté"));
	Spawn.FromArray(Set, TEXT("Particles.Position"), SelectPosition, TEXT("Position Array"), ImpactPosition, DropSweatNiagaraContent::SplashPerImpact);
	UNiagaraNodeFunctionCall* Life = Spawn.Dynamic(Set, TEXT("Particles.Lifetime"), RangedFloat);
	Spawn.Constant(Life, TEXT("Minimum"), 0.25f);
	Spawn.Constant(Life, TEXT("Maximum"), 0.5f);
	// sphère unité : gouttelettes de 0,5 mm de rayon
	Spawn.Constant(Set, TEXT("Particles.Scale"), FVector3f(0.05f));
	// vitesse : cône autour de la normale au point d'impact
	UNiagaraNodeFunctionCall* Cone = Spawn.Module(AddVelocityInCone);
	Spawn.FromArray(Cone, TEXT("Cone Axis"), SelectVector, TEXT("Vector Selection Array"), ImpactDirection, DropSweatNiagaraContent::SplashPerImpact);
	Spawn.Constant(Cone, TEXT("Cone Angle"), 50.f);
	UNiagaraNodeFunctionCall* Speed = Spawn.Dynamic(Cone, TEXT("Velocity Strength"), RangedFloat);
	Spawn.Constant(Speed, TEXT("Minimum"), 40.f);
	Spawn.Constant(Speed, TEXT("Maximum"), 110.f);

	// 3. mise à jour : âge et mort, gravité, intégration
	Update.Module(ParticleState);
	Update.Module(GravityForce);
	Update.Module(SolveForces);

	AddMeshRenderer(Spawn, TEXT("Droplets"), Meshes.Sphere, Meshes.SphereMaterial, 0);

	if (Report.Errors.Num() != Before || !Compile(System, Report)) return nullptr;
	Report.Assets.Add(System);
	return System;
}
