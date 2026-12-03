pipeline {
    agent { label 'altflow-prod-builder' }

    options {
        timestamps()
        disableConcurrentBuilds()
        skipDefaultCheckout(true)
        timeout(time: 90, unit: 'MINUTES')
    }

    parameters {
        string(name: 'BRANCH', defaultValue: 'altflow', description: 'Codeup 分支；构建后自动部署到 Dev ECS')
    }

    environment {
        SOURCE_REPO = 'git@codeup.aliyun.com:692960d0df33344f19408c82/altstory/altflow-harness.git'
        ACR_REGISTRY = 'altstory-registry.cn-beijing.cr.aliyuncs.com'
        ACR_IMAGE = 'altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/altflow-agent'
        ACR_DEPENDENCIES_IMAGE = 'altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/altflow-agent-deps'
        ACR_CREDENTIALS_ID = 'aliyun-acr-push'
        CODEUP_CREDENTIALS_ID = 'codeup-dev-readonly'
        MODELHUB_CREDENTIALS_ID = 'altflow-agent-modelhub-api-key'
        ALTFLOW_AGENT_DEV_HOST = '39.97.33.133'
        ALTFLOW_AGENT_DEV_SSH_CREDENTIALS_ID = 'altflow-agent-dev-ssh'
        ECS_APP_DIR = '/apps/altflow'
        ECS_CONTAINER_NAME = 'altflow-agent'
        RUNTIME_DIR = '/var/lib/altflow'
    }

    stages {
        stage('Validate parameters') {
            steps {
                script {
                    if (!params.BRANCH.matches('[A-Za-z0-9._/-]+') || params.BRANCH.contains('..')) {
                        error('BRANCH 只能填写有效的分支名。')
                    }

                    if (!env.ALTFLOW_AGENT_DEV_HOST?.trim()) {
                        error('请在 Jenkins Job 配置已核验的 ALTFLOW_AGENT_DEV_HOST。')
                    }
                    if (!env.ALTFLOW_AGENT_DEV_SSH_CREDENTIALS_ID?.trim()) {
                        error('请配置 dev ECS 的 ALTFLOW_AGENT_DEV_SSH_CREDENTIALS_ID。')
                    }
                    env.BUILD_BRANCH = params.BRANCH
                }
            }
        }

        stage('Checkout Codeup') {
            steps {
                dir('source') {
                    checkout([
                        $class: 'GitSCM',
                        branches: [[name: "*/${env.BUILD_BRANCH}"]],
                        userRemoteConfigs: [[
                            credentialsId: env.CODEUP_CREDENTIALS_ID,
                            url: env.SOURCE_REPO,
                            refspec: "+refs/heads/${env.BUILD_BRANCH}:refs/remotes/origin/${env.BUILD_BRANCH}"
                        ]],
                        extensions: [[
                            $class: 'CloneOption',
                            noTags: true,
                            shallow: true,
                            depth: 1,
                            honorRefspec: true,
                            timeout: 20
                        ]]
                    ])
                    script {
                        env.RELEASE_SHA = sh(script: 'git rev-parse HEAD', returnStdout: true).trim()
                    }
                }
                echo "已检出 ${env.BUILD_BRANCH}，提交 ${env.RELEASE_SHA}"
            }
        }

        stage('Test, build and push ACR image') {
            steps {
                withCredentials([
                    usernamePassword(credentialsId: env.ACR_CREDENTIALS_ID, usernameVariable: 'ACR_USERNAME', passwordVariable: 'ACR_PASSWORD'),
                    string(credentialsId: env.MODELHUB_CREDENTIALS_ID, variable: 'ALTFLOW_MODELHUB_API_KEY')
                ]) {
                    sh '''
                        set +x
                        set -eu
                        DOCKER_CONFIG="$(mktemp -d)"
                        export DOCKER_CONFIG
                        trap 'docker logout "$ACR_REGISTRY" >/dev/null 2>&1 || true; rm -rf "$DOCKER_CONFIG"' EXIT
                        printf '%s' "$ACR_PASSWORD" | docker login "$ACR_REGISTRY" --username "$ACR_USERNAME" --password-stdin

                        RELEASE_IMAGE="$ACR_IMAGE:$RELEASE_SHA"
                        DEPENDENCIES_IMAGE="$ACR_DEPENDENCIES_IMAGE:$RELEASE_SHA"
                        docker pull "$DEPENDENCIES_IMAGE"
                        DEPENDENCIES_REVISION="$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$DEPENDENCIES_IMAGE")"
                        if [ "$DEPENDENCIES_REVISION" != "$RELEASE_SHA" ]; then
                            echo '依赖镜像提交 SHA 与本次源码提交不一致。' >&2
                            exit 1
                        fi
                        DOCKER_BUILDKIT=1 docker buildx build --platform linux/amd64 --pull \
                            --build-arg ALTFLOW_AGENT_DEPS_IMAGE="$DEPENDENCIES_IMAGE" \
                            --secret id=modelhub_api_key,env=ALTFLOW_MODELHUB_API_KEY \
                            --file source/Dockerfile --target runtime --tag "$RELEASE_IMAGE" --push source

                        if [ "$BUILD_BRANCH" = 'altflow' ]; then
                            docker buildx imagetools create --tag "$ACR_IMAGE:dev-latest" "$RELEASE_IMAGE"
                        fi
                    '''
                }
            }
        }

        stage('Deploy to dev ECS') {
            steps {
                withCredentials([
                    usernamePassword(credentialsId: env.ACR_CREDENTIALS_ID, usernameVariable: 'ACR_USERNAME', passwordVariable: 'ACR_PASSWORD'),
                    sshUserPrivateKey(credentialsId: env.ALTFLOW_AGENT_DEV_SSH_CREDENTIALS_ID, keyFileVariable: 'SSH_KEY', usernameVariable: 'SSH_USER')
                ]) {
                    sh '''
                        set +x
                        set -eu
                        DOCKER_CONFIG="$(mktemp -d)"
                        export DOCKER_CONFIG
                        SSH_OPTS="-i $SSH_KEY -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes"
                        trap 'ssh $SSH_OPTS "$SSH_USER@$ALTFLOW_AGENT_DEV_HOST" "docker logout $ACR_REGISTRY" >/dev/null 2>&1 || true; rm -rf "$DOCKER_CONFIG"' EXIT

                        ssh $SSH_OPTS "$SSH_USER@$ALTFLOW_AGENT_DEV_HOST" \
                            "test -f '$ECS_APP_DIR/.env' && test -d '$RUNTIME_DIR' && command -v docker"
                        printf '%s' "$ACR_PASSWORD" | ssh $SSH_OPTS "$SSH_USER@$ALTFLOW_AGENT_DEV_HOST" \
                            "docker login '$ACR_REGISTRY' --username '$ACR_USERNAME' --password-stdin"
                        ssh $SSH_OPTS "$SSH_USER@$ALTFLOW_AGENT_DEV_HOST" \
                            "bash -s -- '$ACR_IMAGE:$RELEASE_SHA' '$ECS_APP_DIR' '$ECS_CONTAINER_NAME' '$RUNTIME_DIR'" \
                            < source/scripts/deploy-altflow-agent.sh
                    '''
                }
            }
        }
    }

    post {
        success {
            echo "镜像已构建：${env.ACR_IMAGE}:${env.RELEASE_SHA}"
        }
        always {
            deleteDir()
        }
    }
}
